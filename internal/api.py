import json
import mimetypes
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, EmailStr, Field, SecretStr, model_validator
from pydantic_ai import (
    DeferredToolRequests,
    DeferredToolResults,
    ModelMessagesTypeAdapter,
    Tool,
    capture_run_messages,
)
from pydantic_ai.exceptions import AgentRunError, ModelRetry
from pydantic_ai.messages import ModelRequest, TextPart, ToolCallPart

from internal.agent import (
    build_agent,
    explain_model_error,
    is_default_prompt,
    read_prompt,
    reset_prompt,
    write_prompt,
)
from internal.db_manager import ALLOWED_COLUMNS, ROOT, create_db, get_db, get_db_ctxt
from internal.mailer import send_emails
from internal.security import (
    COOKIE,
    DEV,
    SESSION_SECONDS,
    check_login,
    check_password,
    decrypt,
    encrypt,
    hash_password,
    hash_token,
    is_logged_in,
    protect,
    start_session,
)

DB = Annotated[sqlite3.Connection, Depends(get_db, scope="function")]


class Student(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    number: str | None = Field(None, max_length=20)


class GetLimit(BaseModel):
    column: str
    pattern: str
    limit: int = Field(10, ge=1, le=1000)


class Login(BaseModel):
    password: SecretStr = Field(min_length=1, max_length=200)


class NewPassword(BaseModel):
    password: SecretStr = Field(min_length=8, max_length=200)
    current_password: SecretStr | None = Field(None, max_length=200)


class Config(BaseModel):
    name: str | None = Field(None, max_length=100)  # the model's name if left out
    provider: Literal["openai", "anthropic", "google", "custom-openai"]
    model: str = Field(min_length=1, max_length=200)
    key: SecretStr | None = Field(None, min_length=1, max_length=500)
    copy_key_from: int | None = Field(None)  # id of a saved config, instead of a key
    base_url: str | None = Field(None, pattern="^https?://", max_length=500)

    @model_validator(mode="after")
    def custom_needs_url(self):
        if self.provider == "custom-openai" and not self.base_url:
            raise ValueError("custom-openai needs a base_url")
        return self


class EmailConfig(BaseModel):
    email: EmailStr
    password: SecretStr = Field(min_length=1, max_length=500)
    host: str = Field("smtp.gmail.com", min_length=1, max_length=255)
    port: int = Field(587, ge=1, le=65535)


StudentIds = Annotated[list[int], Field(min_length=1, max_length=50)]
Subject = Annotated[str, Field(min_length=1, max_length=200, pattern=r"^[^\r\n]+$")]


class NewEmail(BaseModel):
    student_ids: StudentIds
    subject: Subject
    body: str = Field(min_length=1, max_length=20_000)
    add_to: int | None = Field(None)  # id of this same email, to send it to more students


class NewMessage(BaseModel):
    message: str
    config_id: int


class EditMessage(BaseModel):
    message: str | None = Field(None)
    response: str | None = Field(None)

    @model_validator(mode="after")
    def something_to_edit(self):
        if self.message is None and self.response is None:
            raise ValueError("give a message, a response or both")
        return self


class Approvals(BaseModel):
    config_id: int
    approvals: dict[str, bool]  # tool_call_id -> approved or not


class NewNote(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    content: str | None = Field(None, max_length=20_000)


class Prompt(BaseModel):
    prompt: str = Field(max_length=20_000)


class ConversationTitle(BaseModel):
    title: str = Field(min_length=1, max_length=200)


@asynccontextmanager
async def prepare(app: FastAPI):
    create_db()
    yield


app = FastAPI(
    lifespan=prepare,
    dependencies=[Depends(check_login)],
    # the docs page loads scripts from another website, so it's only for development
    docs_url="/docs" if DEV else None,
    redoc_url=None,
    openapi_url="/openapi.json" if DEV else None,
)
protect(app)


##############################
# Manage login
##############################


def set_cookie(request: Request, response: Response, token: str):
    response.set_cookie(
        COOKIE,
        token,
        max_age=SESSION_SECONDS,
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https",
    )


@app.get("/login")
def get_login(db: DB, request: Request):
    has_password = db.execute("SELECT 1 FROM login").fetchone() is not None
    return {"data": {"has_password": has_password, "logged_in": is_logged_in(db, request)}}


@app.post("/login")
def log_in(db: DB, login: Login, request: Request, response: Response):
    check_password(db, login.password.get_secret_value())
    set_cookie(request, response, start_session(db))
    return {"success": True}


@app.put("/login")
def set_password(db: DB, new: NewPassword, request: Request, response: Response):
    """Create the first password, or change it. Changing it logs out everywhere else."""
    if db.execute("SELECT 1 FROM login").fetchone():
        current = new.current_password.get_secret_value() if new.current_password else ""
        check_password(db, current)

    db.execute(
        "INSERT OR REPLACE INTO login (Id, Password) VALUES (1, ?)",
        (hash_password(new.password.get_secret_value()),),
    )
    db.execute("DELETE FROM sessions")
    set_cookie(request, response, start_session(db))
    return {"success": True}


@app.delete("/login")
def log_out(db: DB, request: Request, response: Response):
    db.execute("DELETE FROM sessions WHERE Token = ?", (hash_token(request.cookies.get(COOKIE, "")),))
    response.delete_cookie(COOKIE)
    return {"success": True}


##############################
# Manage students
##############################


@app.get("/students")
def get_students(
    db: DB,
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0, le=1_000_000),
):
    rows = db.execute(
        "SELECT * FROM students ORDER BY Id LIMIT ? OFFSET ?", (limit, offset)
    ).fetchall()
    total = db.execute("SELECT COUNT(*) FROM students").fetchone()[0]
    return {"students": [dict(row) for row in rows], "total": total}


@app.get("/students/search")
def search_students(db: DB, params: Annotated[GetLimit, Query()]):
    if params.column.lower() not in ALLOWED_COLUMNS:
        raise HTTPException(status_code=400, detail=f"Invalid column: {params.column}")

    rows = db.execute(
        f"SELECT * FROM students WHERE {params.column} LIKE ? LIMIT ?",
        (params.pattern, str(params.limit)),
    ).fetchall()

    return {"data": [dict(row) for row in rows]}


@app.post("/students/new", status_code=201)
def create_new_student(student: Student, db: DB):
    cur = db.execute(
        "INSERT INTO students (Name, Email, Number) VALUES (?, ?, ?)",
        (student.name, student.email, student.number),
    )
    return {
        "id": cur.lastrowid,
        "name": student.name,
        "email": student.email,
        "success": True,
    }


@app.get("/students/{student_id}")
def get_student_by_id(db: DB, student_id: int):
    row = db.execute("SELECT * FROM students WHERE Id = ?", (student_id,)).fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Student not found")

    return {"data": dict(row)}

@app.put("/students/{student_id}")
def update_student_by_id(db: DB, student_id: int, student: Student):
    row = db.execute(
        "UPDATE students SET Name = ?, Email = ?, Number = ? WHERE Id = ? RETURNING *",
        (student.name, student.email, student.number, student_id),
    ).fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Student not found")

    return {"data": dict(row), "success": True}


@app.delete("/students/{student_id}")
def delete_student(student_id: int, db: DB):
    cur = db.execute("DELETE FROM students WHERE Id = ?", (student_id,))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Student not found")
    return {"success": True}


##############################
# Manage notes
##############################


def contains(search: str):
    # % and _ mean "anything" in LIKE, here they are just text
    text = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{text}%"


@app.get("/notes")
def get_notes(
    db: DB,
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0, le=1_000_000),
    search: str = Query("", max_length=200),
    sort: Literal["student", "newest"] = "student",
):
    """All notes with the name of their student, global notes first."""
    source = (
        " FROM notes LEFT JOIN students ON students.Id = notes.StudentId"
        " WHERE notes.Title LIKE :text ESCAPE '\\'"
        " OR notes.Content LIKE :text ESCAPE '\\'"
        " OR students.Name LIKE :text ESCAPE '\\'"
    )
    order = {
        "student": "students.Name COLLATE NOCASE, students.Id, notes.Id DESC",
        "newest": "notes.Id DESC",
    }[sort]
    values = {"text": contains(search), "limit": limit, "offset": offset}
    rows = db.execute(
        f"SELECT notes.*, students.Name AS StudentName {source}"
        f" ORDER BY {order} LIMIT :limit OFFSET :offset",
        values,
    ).fetchall()
    total = db.execute(f"SELECT COUNT(*) {source}", values).fetchone()[0]
    this_week = db.execute(
        "SELECT COUNT(*) FROM notes WHERE Timestamp >= datetime('now', '-7 days')"
    ).fetchone()[0]
    return {"notes": [dict(row) for row in rows], "total": total, "this_week": this_week}


@app.get("/notes/list/global")
def get_global_notes(db: DB):
    rows = db.execute("SELECT * FROM notes WHERE StudentId IS NULL ORDER BY Id").fetchall()

    return {"data": [dict(row) for row in rows]}


@app.post("/notes/new/global")
def create_new_global_note(db: DB, note: NewNote):
    row = db.execute("INSERT INTO notes (Title, Content) VALUES (?, ?) RETURNING *",
        (note.title, note.content)).fetchone()

    return {"data": [dict(row)], "success": True}


@app.get("/notes/list/{student_id}")
def get_student_notes_by_id(db: DB, student_id: int):
    rows = db.execute("SELECT * FROM notes WHERE StudentId = ? ORDER BY Id", (student_id,)).fetchall()

    return {"data": [dict(row) for row in rows]}


@app.post("/notes/new/{student_id}")
def create_new_student_note(db: DB, student_id: int, note: NewNote):
    try:
        row = db.execute("INSERT INTO notes (StudentId, Title, Content) VALUES (?, ?, ?) RETURNING *",
            (student_id, note.title, note.content)).fetchone()
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=404, detail="Student not found")


    return {"data": [dict(row)], "success": True}


@app.put("/notes/{note_id}")
def update_note_by_id(db: DB, note_id: int, note: NewNote):
    row = db.execute(
        "UPDATE notes SET Title = ?, Content = ? WHERE Id = ? RETURNING *",
        (note.title, note.content, note_id),
    ).fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Note not found")

    return {"data": dict(row), "success": True}


@app.delete("/notes/{note_id}")
def delete_note(note_id: int, db: DB):
    cur = db.execute("DELETE FROM notes WHERE Id = ?", (note_id,))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Note not found")
    return {"success": True}


##############################
# Manage configs
##############################


def pick_key(db: sqlite3.Connection, config: Config, saved_id: int | None):
    """The key to save, already encrypted: a new one, or the one of a saved config."""
    if config.key:
        return encrypt(config.key.get_secret_value())
    if saved_id is None:
        raise HTTPException(status_code=400, detail="Enter a key")

    row = db.execute("SELECT * FROM config WHERE Id = ?", (saved_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Config not found")
    if (row["Provider"], row["BaseUrl"]) != (config.provider, config.base_url):
        # otherwise a saved key could be sent to any address
        raise HTTPException(
            status_code=400, detail="Enter the key again, because the provider or base URL changed"
        )
    return row["Key"]


@app.get("/configs")
def get_configs(db: DB):
    rows = db.execute(
        "SELECT Id, Name, Provider, Model, BaseUrl FROM config ORDER BY Id"
    ).fetchall()
    return {"configs": [dict(row) for row in rows]}


@app.post("/configs/new", status_code=201)
def create_new_config(config: Config, db: DB):
    row = db.execute(
        "INSERT INTO config (Name, Provider, Model, Key, BaseUrl) VALUES (?, ?, ?, ?, ?)"
        " RETURNING Id, Name, Provider, Model, BaseUrl",
        (
            config.name or config.model,
            config.provider,
            config.model,
            pick_key(db, config, config.copy_key_from),
            config.base_url,
        ),
    ).fetchone()
    return {"data": dict(row), "success": True}


@app.get("/configs/{config_id}")
def get_config_by_id(db: DB, config_id: int):
    row = db.execute(
        "SELECT Id, Name, Provider, Model, BaseUrl FROM config WHERE Id = ?", (config_id,)
    ).fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Config not found")

    return {"data": dict(row)}


@app.put("/configs/{config_id}")
def update_config(db: DB, config_id: int, config: Config):
    row = db.execute(
        "UPDATE config SET Name = ?, Provider = ?, Model = ?, Key = ?, BaseUrl = ? WHERE Id = ?"
        " RETURNING Id, Name, Provider, Model, BaseUrl",
        (
            config.name or config.model,
            config.provider,
            config.model,
            pick_key(db, config, config_id),
            config.base_url,
            config_id,
        ),
    ).fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Config not found")

    return {"data": dict(row), "success": True}


@app.delete("/configs/{config_id}")
def delete_config(config_id: int, db: DB):
    cur = db.execute("DELETE FROM config WHERE Id = ?", (config_id,))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Config not found")
    return {"success": True}


##############################
# Manage email config
##############################


@app.get("/email-config")
def get_email_config(db: DB):
    row = db.execute("SELECT Email, Host, Port FROM email_config").fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Email config not found")

    return {"data": dict(row)}


@app.put("/email-config")
def set_email_config(config: EmailConfig, db: DB):
    row = db.execute(
        "INSERT OR REPLACE INTO email_config (Id, Email, Password, Host, Port)"
        " VALUES (1, ?, ?, ?, ?) RETURNING Email, Host, Port",
        (config.email, encrypt(config.password.get_secret_value()), config.host, config.port),
    ).fetchone()
    return {"data": dict(row), "success": True}


@app.delete("/email-config")
def delete_email_config(db: DB):
    cur = db.execute("DELETE FROM email_config")
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Email config not found")
    return {"success": True}


##############################
# Manage emails
##############################


def find_recipients(db: sqlite3.Connection, student_ids: list[int]):
    marks = ", ".join("?" * len(student_ids))
    rows = db.execute(
        f"SELECT Id, Name, Email FROM students WHERE Id IN ({marks}) ORDER BY Id", student_ids
    ).fetchall()
    return [dict(row) for row in rows]


def send_and_save(db: sqlite3.Connection, email: NewEmail, by_assistant: bool):
    """Send an email to each student, and remember it and who it didn't reach."""
    students = find_recipients(db, email.student_ids)
    if missing := set(email.student_ids) - {student["Id"] for student in students}:
        raise HTTPException(status_code=404, detail=f"Nothing was sent, students not found: {sorted(missing)}")

    if email.add_to is not None and not db.execute(
        "SELECT 1 FROM emails WHERE Id = ? AND Subject = ? AND Body = ?",
        (email.add_to, email.subject, email.body),
    ).fetchone():
        raise HTTPException(status_code=404, detail="Nothing was sent, email not found")

    config = db.execute("SELECT * FROM email_config").fetchone()
    if not config:
        raise HTTPException(status_code=409, detail="Nothing was sent. Add an email account in settings first")
    config = {**dict(config), "Password": decrypt(config["Password"])}

    # students can share an address, it still gets only one email
    addresses = list(dict.fromkeys(student["Email"] for student in students))
    try:
        results = send_emails(config, addresses, email.subject, email.body)
    except OSError as e:
        raise HTTPException(
            status_code=502, detail=f"Nothing was sent, could not log in to the mail server: {e}"
        ) from e

    email_id = email.add_to or db.execute(
        "INSERT INTO emails (Subject, Body, ByAssistant) VALUES (?, ?, ?)",
        (email.subject, email.body, by_assistant),
    ).lastrowid
    # replaces the old result when it's sent again to someone it didn't reach
    db.executemany(
        "INSERT OR REPLACE INTO email_recipients (EmailId, StudentId, Name, Email, Error)"
        " VALUES (?, ?, ?, ?, ?)",
        [(email_id, s["Id"], s["Name"], s["Email"], results[s["Email"]]) for s in students],
    )
    return {
        "id": email_id,
        "sent": [s for s in students if results[s["Email"]] is None],
        "failed": [{**s, "Error": results[s["Email"]]} for s in students if results[s["Email"]]],
    }


@app.get("/emails")
def get_emails(
    db: DB,
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0, le=1_000_000),
    search: str = Query("", max_length=200),
):
    """Sent emails with everyone they went to, newest first."""
    source = (
        " FROM emails WHERE Subject LIKE :text ESCAPE '\\' OR Body LIKE :text ESCAPE '\\'"
        " OR Id IN (SELECT EmailId FROM email_recipients"
        " WHERE Name LIKE :text ESCAPE '\\' OR Email LIKE :text ESCAPE '\\')"
    )
    values = {"text": contains(search), "limit": limit, "offset": offset}
    rows = db.execute(
        "SELECT *, (SELECT json_group_array(json_object("
        " 'StudentId', StudentId, 'Name', Name, 'Email', Email, 'Error', Error))"
        " FROM email_recipients WHERE EmailId = emails.Id) AS Recipients"
        f"{source} ORDER BY Id DESC LIMIT :limit OFFSET :offset",
        values,
    ).fetchall()
    total = db.execute(f"SELECT COUNT(*) {source}", values).fetchone()[0]
    emails = [{**dict(row), "Recipients": json.loads(row["Recipients"])} for row in rows]
    return {"emails": emails, "total": total}


@app.post("/emails", status_code=201)
def create_new_email(db: DB, email: NewEmail):
    return {"data": send_and_save(db, email, by_assistant=False), "success": True}


##############################
# Manage prompt
##############################


@app.get("/prompt")
def get_prompt():
    return {"data": {"prompt": read_prompt(), "is_default": is_default_prompt()}}


@app.put("/prompt")
def update_prompt(prompt: Prompt):
    write_prompt(prompt.prompt)
    return {**get_prompt(), "success": True}


@app.delete("/prompt")
def delete_prompt():
    """Go back to the default prompt."""
    reset_prompt()
    return {**get_prompt(), "success": True}


##############################
# Manage database tools
##############################

# tools here instead of agent cuz endpoint functions can be reused

Limit = Annotated[int, Field(ge=1, le=1000)]
Offset = Annotated[int, Field(ge=0, le=1_000_000)]
StudentId = int | Literal["global"]  # the model sees "global" instead of null


@contextmanager
def tool_db():
    """Open the database for a tool, and tell the model about errors like "not found"."""
    try:
        with get_db_ctxt() as db:
            yield db
    except HTTPException as e:
        raise ModelRetry(str(e.detail)) from e


def find_note_titles(sql_pattern: str, limit: int, offset: int):
    with tool_db() as db:
        rows = db.execute(
            "SELECT COALESCE(students.Id, 'global') AS Id,"
            " COALESCE(students.Name, 'global') AS Name,"
            " json_group_array(notes.Title ORDER BY notes.Id) AS Titles"
            " FROM notes LEFT JOIN students ON students.Id = notes.StudentId"
            " WHERE notes.Title LIKE ?"
            " GROUP BY students.Id ORDER BY students.Id LIMIT ? OFFSET ?",
            (sql_pattern, limit, offset),
        ).fetchall()

    return [{**dict(row), "Titles": json.loads(row["Titles"])} for row in rows]


def build_tools():

    def list_students(limit: Limit = 100, offset: Offset = 0):
        """
        List students in the database, ordered by id

        Args:
            limit: the amount of rows returned
            offset: the amount of rows to skip
        """
        with tool_db() as db:
            return get_students(db, limit, offset)["students"]

    def search_students(column_name: str, sql_pattern: str, limit: int = 10):
        """
        Search for students in the database

        Args:
            column_name: column from ("id", "name", "email", "number")
            sql_pattern: sql patterns like "%ahmed"
            limit: the amount of rows returned
        """
        if column_name.lower() not in ALLOWED_COLUMNS:
            raise ModelRetry(f"Invalid column: {column_name}")

        with get_db_ctxt() as db:
            rows = db.execute(
                f"SELECT * FROM students WHERE {column_name} LIKE ? LIMIT ?",
                (sql_pattern, str(limit)),
                ).fetchall()

        return [dict(row) for row in rows]

    def add_student(student: Student):
        """Add a new student to the database"""
        with tool_db() as db:
            return create_new_student(student, db)

    def update_student(student_id: int, student: Student):
        """
        Replace all the details of a student

        Args:
            student_id: id of the student to update
            student: the full new details, a number that is left out gets erased
        """
        with tool_db() as db:
            return update_student_by_id(db, student_id, student)

    def remove_student(student_id: int):
        """
        Delete a student and all of their notes

        Args:
            student_id: id of the student to delete
        """
        with tool_db() as db:
            student = get_student_by_id(db, student_id)["data"]
            return {**delete_student(student_id, db), "deleted": student}

    def list_note_titles(limit: Limit = 100, offset: Offset = 0):
        """
        List students that have notes, with their id, name and note titles.

        Args:
            limit: the amount of students returned
            offset: the amount of students to skip
        """
        return find_note_titles("%", limit, offset)

    def search_note_titles(sql_pattern: str, limit: Limit = 10):
        """
        Search note titles, returns the student id, name and matching note titles.

        Args:
            sql_pattern: sql patterns like "%homework%"
            limit: the amount of students returned
        """
        return find_note_titles(sql_pattern, limit, 0)

    def get_notes_by_id(student_id: StudentId):
        """
        Get the note id, title and content of all notes of a student

        Args:
            student_id: id of the student, or "global" for global notes
        """
        with tool_db() as db:
            if student_id == "global":
                notes = get_global_notes(db)["data"]
            else:
                notes = get_student_notes_by_id(db, student_id)["data"]

        return [{key: note[key] for key in ("Id", "Title", "Content")} for note in notes]

    def add_note(student_id: StudentId, note: NewNote):
        """
        Add a new note

        Args:
            student_id: id of the student the note is about, or "global" for a global note
            note: title and content of the note
        """
        with tool_db() as db:
            if student_id == "global":
                result = create_new_global_note(db, note)
                result["data"][0]["StudentId"] = "global"
                return result
            return create_new_student_note(db, student_id, note)

    def update_note(note_id: int, note: NewNote):
        """
        Replace the title and content of a note

        Args:
            note_id: id of the note itself, from get_notes_by_id, not the student id
            note: the full new note, content that is left out gets erased
        """
        with tool_db() as db:
            result = update_note_by_id(db, note_id, note)
            if result["data"]["StudentId"] is None:
                result["data"]["StudentId"] = "global"
            return result

    def remove_note(note_id: int):
        """
        Delete a note

        Args:
            note_id: id of the note itself, from get_notes_by_id, not the student id
        """
        with tool_db() as db:
            row = db.execute("SELECT Id, Title FROM notes WHERE Id = ?", (note_id,)).fetchone()
            return {**delete_note(note_id, db), "deleted": dict(row)}

    def send_email(
        student_ids: StudentIds,
        subject: Subject,
        body: Annotated[str, Field(min_length=1, max_length=20_000)],
    ):
        """
        Email students, each one gets a separate email

        Args:
            student_ids: ids of the students to email, at most 50
            subject: subject of the email, one line
            body: plain text of the email
        """
        email = NewEmail(student_ids=student_ids, subject=subject, body=body)
        try:
            with get_db_ctxt() as db:
                return send_and_save(db, email, by_assistant=True)
        except HTTPException as e:
            if e.status_code == 404:
                raise ModelRetry(str(e.detail)) from e
            return {"error": e.detail}

    return [
        list_students,
        search_students,
        list_note_titles,
        search_note_titles,
        get_notes_by_id,
        # these change data or send emails, so they wait for approval
        Tool(add_student, requires_approval=True),
        Tool(update_student, requires_approval=True),
        Tool(remove_student, name="delete_student", requires_approval=True),
        Tool(add_note, requires_approval=True),
        Tool(update_note, requires_approval=True),
        Tool(remove_note, name="delete_note", requires_approval=True),
        Tool(send_email, requires_approval=True),
    ]


##############################
# Manage conversations
##############################

@app.get("/conversations")
def get_conversations(
    db: DB,
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0, le=1_000_000),
):
    rows = db.execute(
        "SELECT * FROM conversations ORDER BY Id DESC LIMIT ? OFFSET ?", (limit, offset)
    ).fetchall()
    return {"conversations": [dict(row) for row in rows]}


@app.post("/conversations/new", status_code=201)
def create_new_conversation(db: DB):
    cur = db.execute("INSERT INTO conversations DEFAULT VALUES")
    return {
        "id": cur.lastrowid,
        "success": True,
    }


def read_conversation(db: sqlite3.Connection, conv_id: int):
    meta = db.execute("SELECT * FROM conversations WHERE Id = ?", (conv_id,)).fetchone()

    if not meta:
        raise HTTPException(status_code=404, detail="Conversation not found")

    messages = db.execute(
        "SELECT * FROM messages WHERE ConvId = ? ORDER BY Id", (conv_id,)
    ).fetchall()

    return {"metadata": dict(meta), "messages": [dict(row) for row in messages]}


@app.get("/conversations/{conv_id}")
def get_conversation_by_id(db: DB, conv_id: int):
    calls = pending_approvals(load_history(db, conv_id)).values()
    return {
        **read_conversation(db, conv_id),
        "approvals": [describe_approval(db, call) for call in calls],
    }


@app.put("/conversations/{conv_id}")
def update_conversation_by_id(db: DB, conv_id: int, conversation: ConversationTitle):
    row = db.execute(
        "UPDATE conversations SET title = ? WHERE Id = ? RETURNING *",
        (conversation.title, conv_id),
    ).fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Conversation not found")

    return {"data": dict(row), "success": True}


@app.delete("/conversations/{conv_id}")
def delete_conversation(conv_id: int, db: DB):
    cur = db.execute("DELETE FROM conversations WHERE Id = ?", (conv_id,))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Conversation not found")
    db.execute("DELETE FROM messages WHERE ConvId = ?", (conv_id,))
    return {"success": True}


def save_messages(db: sqlite3.Connection, conv_id: int, messages: bytes):
    # saves nothing if the conversation was deleted while the agent was replying
    db.execute(
        "INSERT INTO messages (ConvId, Message) SELECT Id, ? FROM conversations WHERE Id = ?",
        (messages.decode(), conv_id),
    )


def load_history(db: sqlite3.Connection, conv_id: int):
    history = []
    for row in read_conversation(db, conv_id)["messages"]:
        history += ModelMessagesTypeAdapter.validate_json(row["Message"])
    return history


def pending_approvals(history):
    """The tool calls that are still waiting for approval, by their id."""
    pending = {}
    for message in history:
        for part in message.parts:
            if part.part_kind == "tool-call":
                pending[part.tool_call_id] = part
            elif part.part_kind in ("tool-return", "retry-prompt"):
                pending.pop(part.tool_call_id, None)
    return pending


def describe_approval(db: sqlite3.Connection, call: ToolCallPart):
    """What a waiting tool call will do, with names instead of only ids."""
    args = call.args_as_dict()
    approval = {"id": call.tool_call_id, "tool": call.tool_name, "args": args}
    if call.tool_name == "send_email":
        # show who gets the email, not only their ids
        approval["recipients"] = find_recipients(db, args["student_ids"])
    elif call.tool_name in ("update_note", "delete_note"):
        # show the note as it is now, not only its id
        row = db.execute(
            "SELECT notes.*, students.Name AS StudentName FROM notes"
            " LEFT JOIN students ON students.Id = notes.StudentId WHERE notes.Id = ?",
            (args["note_id"],),
        ).fetchone()
        approval["note"] = dict(row) if row else None
    elif call.tool_name in ("update_student", "delete_student", "add_note"):
        # show the student as they are now, and how many notes they have
        row = db.execute(
            "SELECT *, (SELECT COUNT(*) FROM notes WHERE StudentId = students.Id) AS NoteCount"
            " FROM students WHERE Id = ?",
            (args["student_id"],),
        ).fetchone()
        approval["student"] = dict(row) if row else None
    return approval


def save_tool_results(db: sqlite3.Connection, conv_id: int, history, run_messages):
    """
    Save what the approved tools did when the model fails after them,
    so approving again can't repeat it (like sending the same email twice).
    """
    pending = pending_approvals(history)
    results = {
        part.tool_call_id: part
        for message in run_messages
        for part in message.parts
        if part.part_kind in ("tool-return", "retry-prompt") and part.tool_call_id in pending
    }
    if set(results) != set(pending):
        return False

    saved = ModelMessagesTypeAdapter.dump_json([ModelRequest(parts=list(results.values()))])
    save_messages(db, conv_id, saved)
    db.commit()  # the error raised after this would undo it
    return True


def run_agent(db: sqlite3.Connection, conv_id: int, config_id: int, history, message=None, approvals=None):
    config = db.execute("SELECT * FROM config WHERE Id = ?", (config_id,)).fetchone()

    if not config:
        raise HTTPException(status_code=404, detail="Config not found")

    config = {**dict(config), "Key": decrypt(config["Key"])}

    with capture_run_messages() as run_messages:
        try:
            result = build_agent(config, build_tools()).run_sync(
                message, message_history=history, deferred_tool_results=approvals
            )
        except Exception as e:
            if approvals and save_tool_results(db, conv_id, history, run_messages):
                raise HTTPException(
                    status_code=502,
                    detail="Your answer was carried out, but the model failed to reply."
                    " Send a new message to continue",
                ) from e
            if isinstance(e, AgentRunError):
                raise HTTPException(status_code=502, detail=explain_model_error(e)) from e
            raise

    save_messages(db, conv_id, result.new_messages_json())

    if isinstance(result.output, DeferredToolRequests):
        waiting = [describe_approval(db, call) for call in result.output.approvals]
        return {"response": None, "approvals": waiting}

    return {"response": result.output, "approvals": []}


@app.post("/conversations/{conv_id}/send-message")
def send_message(db: DB, conv_id: int, new_message: NewMessage):
    history = load_history(db, conv_id)

    if pending_approvals(history):
        raise HTTPException(status_code=409, detail="Approve or deny the pending changes first")

    return run_agent(db, conv_id, new_message.config_id, history, message=new_message.message)


@app.post("/conversations/{conv_id}/approve")
def approve_changes(db: DB, conv_id: int, answer: Approvals):
    history = load_history(db, conv_id)
    pending = pending_approvals(history)

    if not pending:
        raise HTTPException(status_code=409, detail="Nothing is waiting for approval")
    if set(answer.approvals) != set(pending):
        raise HTTPException(status_code=400, detail=f"Answer exactly these ids: {sorted(pending)}")

    return run_agent(
        db, conv_id, answer.config_id, history,
        approvals=DeferredToolResults(approvals=dict(answer.approvals)),
    )


def is_turn_start(messages):
    return any(part.part_kind == "user-prompt" for message in messages for part in message.parts)


def get_turn(db: sqlite3.Connection, conv_id: int, message_id: int):
    """
    Split a conversation at the turn that has this message.
    Returns the history before it, and the turn itself as (row id, messages) pairs,
    because a turn that waited for approval is saved in more than one row.
    """
    turns = []
    for row in read_conversation(db, conv_id)["messages"]:
        messages = ModelMessagesTypeAdapter.validate_json(row["Message"])
        if not turns or is_turn_start(messages):
            turns.append([])
        turns[-1].append((row["Id"], messages))

    history = []
    for turn in turns:
        if message_id in [row_id for row_id, _ in turn]:
            return history, turn
        for _, messages in turn:
            history += messages

    raise HTTPException(status_code=404, detail="Message not found")


@app.put("/conversations/{conv_id}/messages/{message_id}")
def update_message_by_id(db: DB, conv_id: int, message_id: int, new_message: NewMessage):
    """Resend a message with new text, replacing its turn and everything after it."""
    history, turn = get_turn(db, conv_id, message_id)
    first_id = turn[0][0]
    last_id = read_conversation(db, conv_id)["messages"][-1]["Id"]

    # run first, so the old messages are kept if the agent fails
    result = run_agent(db, conv_id, new_message.config_id, history, message=new_message.message)

    db.execute(
        "DELETE FROM messages WHERE ConvId = ? AND Id BETWEEN ? AND ?",
        (conv_id, first_id, last_id),
    )

    return result


@app.patch("/conversations/{conv_id}/messages/{message_id}")
def edit_message_by_id(db: DB, conv_id: int, message_id: int, edit: EditMessage):
    """Change the text of a message or its response, without running the agent."""
    _, turn = get_turn(db, conv_id, message_id)

    if edit.message is not None:
        for message in turn[0][1]:
            for part in message.parts:
                if part.part_kind == "user-prompt":
                    part.content = edit.message

    if edit.response is not None:
        if pending_approvals([message for _, messages in turn for message in messages]):
            raise HTTPException(status_code=409, detail="Approve or deny the pending changes first")

        # the reply can be split into several text parts, the new text replaces them all
        reply = turn[-1][1][-1]
        if reply.kind != "response":
            raise HTTPException(status_code=409, detail="This message has no response to edit")
        others = [part for part in reply.parts if part.part_kind != "text"]
        reply.parts = [*others, TextPart(edit.response)]

    rows = [
        db.execute(
            "UPDATE messages SET Message = ? WHERE Id = ? RETURNING *",
            (ModelMessagesTypeAdapter.dump_json(messages).decode(), row_id),
        ).fetchone()
        for row_id, messages in turn
    ]

    return {"data": [dict(row) for row in rows], "success": True}


# Windows can say these are plain text, and then the browser refuses to use them
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")

# last, so the routes above come first
app.mount("/", StaticFiles(directory=ROOT / "static", html=True))
