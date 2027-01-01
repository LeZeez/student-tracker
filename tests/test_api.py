import json
import smtplib

import keyring
import keyring.backend
import pytest
from fastapi.testclient import TestClient
from pydantic_ai.exceptions import ModelConnectionError, ModelHTTPError, UnexpectedModelBehavior
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import FunctionModel

from internal import agent, db_manager, security
from internal.api import app

PASSWORD = "correct horse"


class FakeStore(keyring.backend.KeyringBackend):
    """A password store in memory, so tests never touch the real one."""

    priority = 1

    def __init__(self):
        self.saved = {}

    def get_password(self, service, username):
        return self.saved.get((service, username))

    def set_password(self, service, username, password):
        self.saved[service, username] = password


@pytest.fixture
def visitor(tmp_path, monkeypatch):
    """Someone who isn't logged in, on an app that has no password yet."""
    keyring.set_keyring(FakeStore())
    security.last_tries.clear()
    # Use a new, empty database for each test, never the real one.
    monkeypatch.setattr(db_manager, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(agent, "PROMPT_PATH", tmp_path / "PROMPT.md")
    monkeypatch.setattr(agent, "DEFAULT_PROMPT_PATH", tmp_path / "DEFAULT.md")
    (tmp_path / "DEFAULT.md").write_text("Default.")
    db_manager.create_db()
    return TestClient(app, base_url="http://127.0.0.1")


@pytest.fixture
def client(visitor):
    assert visitor.put("/login", json={"password": PASSWORD}).status_code == 200
    return visitor


def test_update_changes_the_student(client):
    # Arrange: add someone to update.
    old = {"name": "Sara", "email": "sara@example.com", "number": "0700"}
    student_id = client.post("/students/new", json=old).json()["id"]

    # Act: update them.
    new = {"name": "Sara Ali", "email": "sara.ali@example.com", "number": "0711"}
    response = client.put(f"/students/{student_id}", json=new)

    # Assert: the reply is right, and the change was really saved.
    assert response.status_code == 200
    saved = client.get(f"/students/{student_id}").json()["data"]
    assert saved == {
        "Id": student_id,
        "Name": "Sara Ali",
        "Email": "sara.ali@example.com",
        "Number": "0711",
    }


def start_chat(client, monkeypatch, *calls):
    """Start a chat with a fake model that makes these tool calls, then says done."""

    def reply(messages, info):
        turn = sum(m.kind == "response" for m in messages)
        if turn < len(calls):
            name, args = calls[turn]
            return ModelResponse(parts=[ToolCallPart(name, args, tool_call_id=f"call{turn}")])
        return ModelResponse(parts=[TextPart("done")])

    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(reply))
    config = {"provider": "openai", "model": "fake", "key": "fake"}
    config_id = client.post("/configs/new", json=config).json()["data"]["Id"]
    conv_id = client.post("/conversations/new").json()["id"]
    response = client.post(
        f"/conversations/{conv_id}/send-message",
        json={"message": "hi", "config_id": config_id},
    )
    assert response.status_code == 200, response.text
    return conv_id, config_id, response.json()


def tool_results(client, conv_id):
    rows = client.get(f"/conversations/{conv_id}").json()["messages"]
    return [
        part["content"]
        for row in rows
        for message in json.loads(row["Message"])
        for part in message["parts"]
        if part["part_kind"] == "tool-return"
    ]


SARA = {"name": "Sara", "email": "sara@example.com", "number": "0700"}


@pytest.mark.parametrize("approved", [True, False])
@pytest.mark.parametrize(
    "tool, args, changed",
    [
        ("add_student", SARA, lambda c: len(c.get("/students").json()["students"]) == 2),
        (
            "update_student",
            {"student_id": 1, "student": {**SARA, "name": "Sara Ali"}},
            lambda c: c.get("/students/1").json()["data"]["Name"] == "Sara Ali",
        ),
        ("delete_student", {"student_id": 1}, lambda c: c.get("/students/1").status_code == 404),
        (
            "add_note",
            {"student_id": 1, "note": {"title": "Late"}},
            lambda c: len(c.get("/notes/list/1").json()["data"]) == 1,
        ),
        (
            "add_note",
            {"student_id": "global", "note": {"title": "Holiday"}},
            lambda c: len(c.get("/notes/list/global").json()["data"]) == 1,
        ),
    ],
)
def test_changes_wait_for_approval(client, monkeypatch, tool, args, changed, approved):
    client.post("/students/new", json=SARA)
    conv_id, config_id, reply = start_chat(client, monkeypatch, (tool, args))

    # Nothing happens until it is approved, and the chat waits for the answer.
    approval = {"id": "call0", "tool": tool, "args": args}
    if tool != "add_student":
        student = {"Id": 1, "Name": "Sara", "Email": "sara@example.com", "Number": "0700", "NoteCount": 0}
        approval["student"] = student if args["student_id"] == 1 else None
    assert reply == {"response": None, "approvals": [approval]}
    assert not changed(client)
    message = {"message": "hello?", "config_id": config_id}
    assert client.post(f"/conversations/{conv_id}/send-message", json=message).status_code == 409
    url = f"/conversations/{conv_id}/approve"
    assert client.post(url, json={"config_id": config_id, "approvals": {"x": True}}).status_code == 400

    answer = {"config_id": config_id, "approvals": {"call0": approved}}
    assert client.post(url, json=answer).json() == {"response": "done", "approvals": []}
    assert changed(client) == approved

    # The same approval can't be used twice.
    assert client.post(url, json=answer).status_code == 409


def test_reading_tools_need_no_approval(client, monkeypatch):
    client.post("/students/new", json=SARA)
    client.post("/students/new", json={**SARA, "name": "Omar"})
    client.post("/notes/new/2", json={"title": "Late", "content": "10 min"})
    client.post("/notes/new/2", json={"title": "Homework"})
    client.post("/notes/new/global", json={"title": "Holiday"})

    conv_id, _, reply = start_chat(
        client,
        monkeypatch,
        ("list_students", {"limit": 1, "offset": 1}),
        ("list_note_titles", {}),
        ("search_note_titles", {"sql_pattern": "%home%"}),
        ("get_notes_by_id", {"student_id": 2}),
        ("get_notes_by_id", {"student_id": "global"}),
    )

    assert reply == {"response": "done", "approvals": []}
    assert tool_results(client, conv_id) == [
        [{"Id": 2, "Name": "Omar", "Email": "sara@example.com", "Number": "0700"}],
        [
            {"Id": "global", "Name": "global", "Titles": ["Holiday"]},
            {"Id": 2, "Name": "Omar", "Titles": ["Late", "Homework"]},
        ],
        [{"Id": 2, "Name": "Omar", "Titles": ["Homework"]}],
        [
            {"Id": 1, "Title": "Late", "Content": "10 min"},
            {"Id": 2, "Title": "Homework", "Content": None},
        ],
        [{"Id": 3, "Title": "Holiday", "Content": None}],
    ]


def test_changing_a_missing_student_does_not_crash(client, monkeypatch):
    conv_id, config_id, _ = start_chat(client, monkeypatch, ("delete_student", {"student_id": 9}))
    answer = {"config_id": config_id, "approvals": {"call0": True}}
    response = client.post(f"/conversations/{conv_id}/approve", json=answer)
    assert response.json() == {"response": "done", "approvals": []}
    assert client.get(f"/conversations/{conv_id}").status_code == 200


def test_added_global_note_has_no_null_id(client, monkeypatch):
    args = {"student_id": "global", "note": {"title": "Holiday"}}
    conv_id, config_id, _ = start_chat(client, monkeypatch, ("add_note", args))
    answer = {"config_id": config_id, "approvals": {"call0": True}}
    client.post(f"/conversations/{conv_id}/approve", json=answer)
    assert tool_results(client, conv_id)[0]["data"][0]["StudentId"] == "global"


def chat_texts(client, conv_id):
    """Every user and assistant text in the conversation, in order."""
    rows = client.get(f"/conversations/{conv_id}").json()["messages"]
    return [
        part["content"]
        for row in rows
        for message in json.loads(row["Message"])
        for part in message["parts"]
        if part["part_kind"] in ("user-prompt", "text")
    ]


@pytest.fixture
def echo_chat(client, monkeypatch):
    """A chat with the turns one, two, three. The fake model replies with all it was told."""

    def reply(messages, info):
        said = [p.content for m in messages for p in m.parts if p.part_kind == "user-prompt"]
        if said[-1] == "crash":
            raise RuntimeError("the model is down")
        return ModelResponse(parts=[TextPart("+".join(said))])

    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(reply))
    config = {"provider": "openai", "model": "fake", "key": "fake"}
    config_id = client.post("/configs/new", json=config).json()["data"]["Id"]
    conv_id = client.post("/conversations/new").json()["id"]
    for text in ("one", "two", "three"):
        body = {"message": text, "config_id": config_id}
        client.post(f"/conversations/{conv_id}/send-message", json=body)
    ids = [row["Id"] for row in client.get(f"/conversations/{conv_id}").json()["messages"]]
    return f"/conversations/{conv_id}/messages", conv_id, config_id, ids


def test_update_message_reruns_from_there(client, echo_chat):
    url, conv_id, config_id, ids = echo_chat
    body = {"message": "new", "config_id": config_id}
    response = client.put(f"{url}/{ids[1]}", json=body)
    assert response.json() == {"response": "one+new", "approvals": []}
    assert chat_texts(client, conv_id) == ["one", "one", "new", "one+new"]


def test_failed_update_keeps_the_old_messages(client, echo_chat):
    url, conv_id, config_id, ids = echo_chat
    before = chat_texts(client, conv_id)
    with pytest.raises(RuntimeError):
        client.put(f"{url}/{ids[0]}", json={"message": "crash", "config_id": config_id})
    assert chat_texts(client, conv_id) == before


def test_edit_message_changes_only_the_text(client, echo_chat):
    url, conv_id, config_id, ids = echo_chat
    response = client.patch(f"{url}/{ids[1]}", json={"message": "2", "response": "ok"})
    assert response.json()["success"]
    assert chat_texts(client, conv_id) == ["one", "one", "2", "ok", "three", "one+two+three"]

    # The next reply sees the edited text.
    body = {"message": "four", "config_id": config_id}
    reply = client.post(f"/conversations/{conv_id}/send-message", json=body).json()
    assert reply["response"] == "one+2+three+four"


def test_bad_message_edits(client, echo_chat):
    url, _, config_id, ids = echo_chat
    other = client.post("/conversations/new").json()["id"]
    body = {"message": "x", "config_id": config_id}
    assert client.put(f"{url}/999", json=body).status_code == 404
    assert client.patch(f"{url}/999", json={"message": "x"}).status_code == 404
    assert client.patch(f"/conversations/{other}/messages/{ids[0]}", json={"message": "x"}).status_code == 404
    assert client.patch(f"{url}/{ids[0]}", json={}).status_code == 422


def test_editing_a_turn_that_needed_approval(client, monkeypatch):
    client.post("/students/new", json=SARA)
    call = ("delete_student", {"student_id": 1})
    conv_id, config_id, _ = start_chat(client, monkeypatch, call)
    url = f"/conversations/{conv_id}/messages"
    assert client.patch(f"{url}/1", json={"response": "x"}).status_code == 409

    answer = {"config_id": config_id, "approvals": {"call0": False}}
    client.post(f"/conversations/{conv_id}/approve", json=answer)

    # The turn is saved in two rows, either id means the whole turn.
    client.patch(f"{url}/2", json={"message": "bye", "response": "kept"})
    assert chat_texts(client, conv_id) == ["bye", "kept"]

    # Resending removes both rows, and asks for approval again.
    reply = client.put(f"{url}/2", json={"message": "again", "config_id": config_id}).json()
    assert [a["tool"] for a in reply["approvals"]] == ["delete_student"]
    assert chat_texts(client, conv_id) == ["again"]


EMAIL_CONFIG = {"email": "teacher@example.com", "password": "very-secret"}
EMAIL = {"student_ids": [1, 2], "subject": "Exam", "body": "Thursday at 9"}


@pytest.fixture
def outbox(client, monkeypatch):
    """Two students, and a fake mail server that collects emails instead of sending them."""
    sent = []

    class FakeSMTP:
        def __init__(self, host, port, timeout):
            self.secure = False

        def starttls(self, context):
            self.secure = True

        def login(self, email, password):
            assert self.secure
            if password != EMAIL_CONFIG["password"]:
                raise smtplib.SMTPAuthenticationError(535, b"bad password")

        def send_message(self, msg):
            if msg["To"] == "bad@example.com":
                raise smtplib.SMTPRecipientsRefused({msg["To"]: (550, b"no such mailbox")})
            sent.append((msg["From"], msg["To"], msg["Subject"], msg.get_content().strip()))

        def close(self):
            pass

    monkeypatch.setattr(smtplib, "SMTP", FakeSMTP)
    client.post("/students/new", json=SARA)
    client.post("/students/new", json={"name": "Omar", "email": "omar@example.com"})
    return sent


def test_email_config_never_shows_the_password(client):
    assert client.get("/email-config").status_code == 404
    saved = {"Email": "teacher@example.com", "Host": "smtp.gmail.com", "Port": 587}
    assert client.put("/email-config", json=EMAIL_CONFIG).json() == {"data": saved, "success": True}
    assert client.get("/email-config").json() == {"data": saved}

    # Setting it again replaces it.
    client.put("/email-config", json={**EMAIL_CONFIG, "port": 465})
    assert client.get("/email-config").json()["data"]["Port"] == 465

    assert client.delete("/email-config").status_code == 200
    assert client.delete("/email-config").status_code == 404


@pytest.mark.parametrize("approved", [True, False])
def test_email_waits_for_approval(client, monkeypatch, outbox, approved):
    client.put("/email-config", json=EMAIL_CONFIG)
    conv_id, config_id, reply = start_chat(client, monkeypatch, ("send_email", EMAIL))

    assert reply["approvals"][0]["recipients"] == [
        {"Id": 1, "Name": "Sara", "Email": "sara@example.com"},
        {"Id": 2, "Name": "Omar", "Email": "omar@example.com"},
    ]
    assert outbox == []

    answer = {"config_id": config_id, "approvals": {"call0": approved}}
    assert client.post(f"/conversations/{conv_id}/approve", json=answer).status_code == 200
    assert outbox == (
        [
            ("teacher@example.com", "sara@example.com", "Exam", "Thursday at 9"),
            ("teacher@example.com", "omar@example.com", "Exam", "Thursday at 9"),
        ]
        if approved
        else []
    )
    assert "very-secret" not in client.get(f"/conversations/{conv_id}").text


def send(client, monkeypatch, args):
    conv_id, config_id, _ = start_chat(client, monkeypatch, ("send_email", args))
    answer = {"config_id": config_id, "approvals": {"call0": True}}
    assert client.post(f"/conversations/{conv_id}/approve", json=answer).status_code == 200
    return tool_results(client, conv_id)


def test_email_reports_who_failed(client, monkeypatch, outbox):
    client.put("/email-config", json=EMAIL_CONFIG)
    client.put("/students/1", json={"name": "Sara", "email": "bad@example.com"})
    result = send(client, monkeypatch, EMAIL)[0]
    assert [s["Name"] for s in result["sent"]] == ["Omar"]
    assert [s["Name"] for s in result["failed"]] == ["Sara"]
    assert "no such mailbox" in result["failed"][0]["Error"]


def test_email_problems_send_nothing(client, monkeypatch, outbox):
    assert "in settings first" in send(client, monkeypatch, EMAIL)[0]["error"]
    client.put("/email-config", json={**EMAIL_CONFIG, "password": "wrong"})
    assert "could not log in" in send(client, monkeypatch, EMAIL)[0]["error"]
    client.put("/email-config", json=EMAIL_CONFIG)
    send(client, monkeypatch, {**EMAIL, "student_ids": [1, 99]})
    assert outbox == []


@pytest.mark.parametrize("bad", [{"student_ids": list(range(1, 52))}, {"subject": "a\nBcc: x@example.com"}])
def test_bad_email_never_reaches_approval(client, monkeypatch, outbox, bad):
    _, _, reply = start_chat(client, monkeypatch, ("send_email", {**EMAIL, **bad}))
    assert reply == {"response": "done", "approvals": []}


def test_writing_an_email_yourself(client, outbox):
    assert client.post("/emails", json=EMAIL).status_code == 409  # no email account yet
    client.put("/email-config", json={**EMAIL_CONFIG, "password": "wrong"})
    assert client.post("/emails", json=EMAIL).status_code == 502
    client.put("/email-config", json=EMAIL_CONFIG)
    for bad in ({"student_ids": [1, 99]}, {"add_to": 5}):
        assert client.post("/emails", json={**EMAIL, **bad}).status_code == 404
    for bad in ({"student_ids": []}, {"body": ""}, {"subject": "a\nBcc: x@example.com"}):
        assert client.post("/emails", json={**EMAIL, **bad}).status_code == 422
    assert outbox == []
    assert client.get("/emails").json() == {"emails": [], "total": 0}

    # One that doesn't arrive is remembered, and sending it there again replaces the result.
    client.put("/students/1", json={"name": "Sara", "email": "bad@example.com"})
    sent = client.post("/emails", json=EMAIL).json()["data"]
    assert ([s["Name"] for s in sent["sent"]], [s["Name"] for s in sent["failed"]]) == (["Omar"], ["Sara"])
    client.put("/students/1", json=SARA)
    client.post("/emails", json={**EMAIL, "student_ids": [1], "add_to": sent["id"]})
    (email,) = client.get("/emails").json()["emails"]
    assert sorted((r["Name"], r["Email"], r["Error"]) for r in email["Recipients"]) == [
        ("Omar", "omar@example.com", None), ("Sara", "sara@example.com", None),
    ]
    assert len(outbox) == 2


def test_email_history_has_yours_and_the_assistants(client, monkeypatch, outbox):
    client.put("/email-config", json=EMAIL_CONFIG)
    client.post("/emails", json={**EMAIL, "student_ids": [2], "subject": "100% done"})
    send(client, monkeypatch, EMAIL)
    emails = client.get("/emails").json()["emails"]
    assert [(e["Subject"], e["ByAssistant"], len(e["Recipients"])) for e in emails] == [("Exam", 1, 2), ("100% done", 0, 1)]

    def found(search):
        return [e["Subject"] for e in client.get("/emails", params={"search": search}).json()["emails"]]

    assert (found("%"), found("sara"), found("thursday")) == (["100% done"], ["Exam"], ["Exam", "100% done"])

    # Deleting a student keeps the email, without pointing to whoever gets that id next.
    client.delete("/students/2")
    client.post("/students/new", json={"name": "New", "email": "new@example.com"})
    assert [(r["StudentId"], r["Name"]) for r in client.get("/emails").json()["emails"][1]["Recipients"]] == [(None, "Omar")]


def test_model_failing_after_an_email_does_not_send_it_twice(client, monkeypatch, outbox):
    client.put("/email-config", json=EMAIL_CONFIG)
    conv_id, config_id, _ = start_chat(client, monkeypatch, ("send_email", EMAIL))
    working = agent.build_model

    def crash(messages, info):
        raise RuntimeError("the model is down")

    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(crash))
    url = f"/conversations/{conv_id}"
    answer = {"config_id": config_id, "approvals": {"call0": True}}
    assert client.post(f"{url}/approve", json=answer).status_code == 502
    assert len(outbox) == 2

    # The approval is used up, there is no reply to edit, and the chat can go on.
    monkeypatch.setattr(agent, "build_model", working)
    assert client.post(f"{url}/approve", json=answer).status_code == 409
    assert client.patch(f"{url}/messages/1", json={"response": "x"}).status_code == 409
    body = {"message": "did it work?", "config_id": config_id}
    assert client.post(f"{url}/send-message", json=body).json()["response"] == "done"
    assert len(outbox) == 2


def test_agent_has_only_the_tracker_tools(client, monkeypatch):
    seen = []

    def look(messages, info):
        seen.extend(tool.name for tool in info.function_tools)
        return ModelResponse(parts=[TextPart("done")])

    start_chat(client, monkeypatch)
    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(look))
    client.post("/conversations/1/send-message", json={"message": "hi", "config_id": 1})
    assert sorted(seen) == [
        "add_note",
        "add_student",
        "delete_note",
        "delete_student",
        "get_notes_by_id",
        "list_note_titles",
        "list_students",
        "search_note_titles",
        "search_students",
        "send_email",
        "update_note",
        "update_student",
    ]


def test_update_and_delete_note(client):
    client.post("/students/new", json=SARA)
    note = client.post("/notes/new/1", json={"title": "Late", "content": "10 min"}).json()["data"][0]
    client.post("/notes/new/global", json={"title": "Holiday"})

    response = client.put(f"/notes/{note['Id']}", json={"title": "Absent", "content": "sick"})
    assert response.json()["data"] == {**note, "Title": "Absent", "Content": "sick"}
    assert client.get("/notes/list/1").json()["data"] == [response.json()["data"]]

    assert client.delete(f"/notes/{note['Id']}").json() == {"success": True}
    assert client.get("/notes/list/1").json()["data"] == []
    assert len(client.get("/notes/list/global").json()["data"]) == 1

    assert client.put(f"/notes/{note['Id']}", json={"title": "x"}).status_code == 404
    assert client.delete(f"/notes/{note['Id']}").status_code == 404


def test_rename_and_delete_conversation(client, echo_chat):
    _, conv_id, _, _ = echo_chat
    url = f"/conversations/{conv_id}"
    other = client.post("/conversations/new").json()["id"]

    assert client.put(url, json={"title": "Exam week"}).json()["data"]["title"] == "Exam week"
    titles = [c["title"] for c in client.get("/conversations").json()["conversations"]]
    assert titles == ["Untitled", "Exam week"]
    assert client.put(url, json={"title": ""}).status_code == 422

    assert client.delete(url).json() == {"success": True}
    assert client.get(url).status_code == 404
    assert client.get(f"/conversations/{other}").status_code == 200
    with db_manager.get_db_ctxt() as db:
        assert db.execute("SELECT COUNT(*) FROM messages").fetchone()[0] == 0

    assert client.put(url, json={"title": "x"}).status_code == 404
    assert client.delete(url).status_code == 404


def test_deleting_a_conversation_during_a_reply_leaves_nothing_behind(client, monkeypatch, echo_chat):
    _, conv_id, config_id, _ = echo_chat

    def reply(messages, info):
        client.delete(f"/conversations/{conv_id}")
        return ModelResponse(parts=[TextPart("too late")])

    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(reply))
    body = {"message": "hi", "config_id": config_id}
    client.post(f"/conversations/{conv_id}/send-message", json=body)
    with db_manager.get_db_ctxt() as db:
        assert db.execute("SELECT COUNT(*) FROM messages").fetchone()[0] == 0


def test_a_fresh_clone_creates_the_database_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(db_manager, "DB_PATH", tmp_path / "database" / "database.db")
    db_manager.create_db()
    assert db_manager.DB_PATH.exists()


@pytest.mark.parametrize("approved", [True, False])
@pytest.mark.parametrize(
    "tool, args, after",
    [
        ("update_note", {"note_id": 1, "note": {"title": "Exam", "content": "Friday"}}, [("Exam", "Friday")]),
        ("delete_note", {"note_id": 1}, []),
    ],
)
def test_changing_notes_waits_for_approval(client, monkeypatch, tool, args, after, approved):
    note = client.post("/notes/new/global", json={"title": "Holiday"}).json()["data"][0]

    def notes():
        rows = client.get("/notes/list/global").json()["data"]
        return [(row["Title"], row["Content"]) for row in rows]

    conv_id, config_id, reply = start_chat(client, monkeypatch, (tool, args))
    assert reply["approvals"] == [{"id": "call0", "tool": tool, "args": args, "note": {**note, "StudentName": None}}]
    assert notes() == [("Holiday", None)]

    answer = {"config_id": config_id, "approvals": {"call0": approved}}
    client.post(f"/conversations/{conv_id}/approve", json=answer)
    assert notes() == (after if approved else [("Holiday", None)])
    if approved and tool == "update_note":
        assert tool_results(client, conv_id)[0]["data"]["StudentId"] == "global"


def test_changing_a_missing_note_does_not_crash(client, monkeypatch):
    conv_id, config_id, reply = start_chat(client, monkeypatch, ("delete_note", {"note_id": 9}))
    assert reply["approvals"][0]["note"] is None
    answer = {"config_id": config_id, "approvals": {"call0": True}}
    response = client.post(f"/conversations/{conv_id}/approve", json=answer)
    assert response.json() == {"response": "done", "approvals": []}


def test_deleting_a_student_shows_how_many_notes_go_with_them(client, monkeypatch):
    client.post("/students/new", json=SARA)
    client.post("/students/new", json={**SARA, "name": "Omar"})
    for student_id in (1, 1, 1, 2):
        client.post(f"/notes/new/{student_id}", json={"title": "Late"})
    client.post("/notes/new/global", json={"title": "Holiday"})

    _, _, reply = start_chat(client, monkeypatch, ("delete_student", {"student_id": 1}))
    student = reply["approvals"][0]["student"]
    assert (student["Name"], student["NoteCount"]) == ("Sara", 3)

    _, _, reply = start_chat(client, monkeypatch, ("delete_student", {"student_id": 9}))
    assert reply["approvals"][0]["student"] is None


@pytest.mark.parametrize("declined", [set(), {3, 7}, set(range(1, 21))])
def test_answering_many_changes_at_once(client, monkeypatch, declined):
    for i in range(1, 21):
        client.post("/students/new", json={**SARA, "name": f"Student {i}"})

    def reply(messages, info):
        if any(m.kind == "response" for m in messages):
            return ModelResponse(parts=[TextPart("done")])
        return ModelResponse(parts=[
            ToolCallPart("delete_student", {"student_id": i}, tool_call_id=str(i)) for i in range(1, 21)
        ])

    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(reply))
    config = {"provider": "openai", "model": "fake", "key": "fake"}
    config_id = client.post("/configs/new", json=config).json()["data"]["Id"]
    conv_id = client.post("/conversations/new").json()["id"]
    message = {"message": "delete everyone", "config_id": config_id}
    waiting = client.post(f"/conversations/{conv_id}/send-message", json=message).json()["approvals"]
    assert len(waiting) == 20

    answers = {call["id"]: int(call["id"]) not in declined for call in waiting}
    response = client.post(
        f"/conversations/{conv_id}/approve", json={"config_id": config_id, "approvals": answers}
    )
    assert response.json() == {"response": "done", "approvals": []}
    assert {s["Id"] for s in client.get("/students").json()["students"]} == declined


def test_changed_prompt_is_used_from_the_next_message(client, monkeypatch):
    default = {"prompt": "Default.", "is_default": True}
    assert client.get("/prompt").json() == {"data": default}
    conv_id, config_id, _ = start_chat(client, monkeypatch)

    seen = []

    def look(messages, info):
        seen.append(info.instructions or "")
        return ModelResponse(parts=[TextPart("done")])

    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(look))
    url, body = f"/conversations/{conv_id}/send-message", {"message": "hi", "config_id": config_id}
    prompts = ["Be brief.\nردّ بالعربية 🙂", "Be funny.", ""]
    for prompt in prompts:
        data = {"prompt": prompt, "is_default": False}
        assert client.put("/prompt", json={"prompt": prompt}).json() == {"data": data, "success": True}
        assert client.get("/prompt").json() == {"data": data}
        client.post(url, json=body)

    # Reverting brings the default back, and doing it twice is fine.
    for _ in range(2):
        assert client.delete("/prompt").json() == {"data": default, "success": True}
    client.post(url, json=body)

    assert seen == [*prompts, "Default."]
    assert client.put("/prompt", json={"prompt": "x" * 20_001}).status_code == 422


def test_config_names_and_keeping_the_key(client):
    config = {"provider": "custom-openai", "model": "gemini", "base_url": "http://localhost:1"}
    assert client.post("/configs/new", json=config).status_code == 400  # no key
    saved = client.post("/configs/new", json={**config, "key": "k1"}).json()["data"]
    assert saved["Name"] == "gemini"
    url = f"/configs/{saved['Id']}"

    def key(config_id):
        with db_manager.get_db_ctxt() as db:
            row = db.execute("SELECT Key FROM config WHERE Id = ?", (config_id,)).fetchone()
        return security.decrypt(row["Key"])

    # Saving without a key keeps it, but only while it goes to the same place.
    assert client.put(url, json={**config, "name": "Home"}).json()["data"]["Name"] == "Home"
    assert key(saved["Id"]) == "k1"
    moved = {**config, "base_url": "http://evil.example"}
    assert client.put(url, json=moved).status_code == 400
    assert client.post("/configs/new", json={**moved, "copy_key_from": saved["Id"]}).status_code == 400
    assert client.put(url, json={**moved, "key": "k2"}).status_code == 200
    assert key(saved["Id"]) == "k2"

    # Duplicating copies the key without showing it.
    copy = client.post("/configs/new", json={**moved, "name": "Copy", "copy_key_from": saved["Id"]})
    assert "k2" not in copy.text
    assert key(copy.json()["data"]["Id"]) == "k2"
    assert client.put("/configs/99", json=config).status_code == 404


def test_list_all_notes(client):
    for name in ("sara", "Omar"):
        client.post("/students/new", json={**SARA, "name": name})
    client.post("/notes/new/1", json={"title": "Late", "content": "100% late"})
    client.post("/notes/new/2", json={"title": "Homework"})
    client.post("/notes/new/global", json={"title": "Holiday"})
    with db_manager.get_db_ctxt() as db:
        db.execute("UPDATE notes SET Timestamp = datetime('now', '-8 days') WHERE Id = 1")

    def titles(**params):
        data = client.get("/notes", params=params).json()
        assert data["this_week"] == 2
        return [note["Title"] for note in data["notes"]], data["total"]

    assert titles() == (["Holiday", "Homework", "Late"], 3)
    assert titles(sort="newest", limit=1) == (["Holiday"], 3)
    assert titles(limit=1, offset=1) == (["Homework"], 3)
    assert titles(search="omar") == (["Homework"], 1)
    assert titles(search="0% l") == (["Late"], 1)
    assert titles(search="%") == (["Late"], 1)
    assert titles(search="_") == ([], 0)
    assert client.get("/notes").json()["notes"][1]["StudentName"] == "Omar"
    assert client.get("/students").json()["total"] == 2


def test_waiting_approvals_are_there_when_a_chat_is_reopened(client, monkeypatch):
    client.post("/students/new", json=SARA)
    conv_id, config_id, reply = start_chat(client, monkeypatch, ("delete_student", {"student_id": 1}))
    assert client.get(f"/conversations/{conv_id}").json()["approvals"] == reply["approvals"]

    answer = {"config_id": config_id, "approvals": {"call0": False}}
    client.post(f"/conversations/{conv_id}/approve", json=answer)
    assert client.get(f"/conversations/{conv_id}").json()["approvals"] == []


@pytest.mark.parametrize(
    "error, says",
    [
        (ModelHTTPError(401, "m"), "rejected the key"),
        (ModelHTTPError(404, "m"), "doesn't know this model"),
        (ModelHTTPError(429, "m"), "limit is reached"),
        (ModelHTTPError(400, "m", {"error": "private details"}), "refused the request (400)"),
        (ModelHTTPError(503, "m"), "having problems"),
        (ModelConnectionError("m", "Connection error."), "Could not reach the model"),
        (UnexpectedModelBehavior("odd"), "can't be used"),
    ],
)
def test_model_errors_are_explained(client, monkeypatch, error, says):
    conv_id, config_id, _ = start_chat(client, monkeypatch)

    def fail(messages, info):
        raise error

    monkeypatch.setattr(agent, "build_model", lambda config: FunctionModel(fail))
    body = {"message": "hi", "config_id": config_id}
    response = client.post(f"/conversations/{conv_id}/send-message", json=body)
    assert response.status_code == 502
    assert says in response.json()["detail"]
    assert "private" not in response.text


def test_deleting_by_chat_says_what_was_deleted(client, monkeypatch):
    client.post("/students/new", json=SARA)
    client.post("/notes/new/global", json={"title": "Holiday"})
    for tool, args, name in (
        ("delete_student", {"student_id": 1}, SARA["name"]),
        ("delete_note", {"note_id": 1}, "Holiday"),
    ):
        conv_id, config_id, _ = start_chat(client, monkeypatch, (tool, args))
        answer = {"config_id": config_id, "approvals": {"call0": True}}
        client.post(f"/conversations/{conv_id}/approve", json=answer)
        deleted = tool_results(client, conv_id)[0]["deleted"]
        assert name in (deleted.get("Name"), deleted.get("Title"))
