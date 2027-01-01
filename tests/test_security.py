import os
import sqlite3
import time

import keyring
import pytest
from fastapi.testclient import TestClient
from keyring.backends.fail import Keyring as NoStore

from internal import db_manager, security
from internal.api import app
from tests.test_api import EMAIL_CONFIG, PASSWORD, client, visitor  # noqa: F401

CONFIG = {"provider": "openai", "model": "gpt", "key": "sk-top-secret"}


def another_browser():
    return TestClient(app, base_url="http://127.0.0.1")


##############################
# Login
##############################


def test_every_route_needs_a_login(visitor):
    checked = 0
    for route in app.routes:
        for method in getattr(route, "methods", None) or ():
            if route.path == "/login" or method == "HEAD":
                continue
            path = route.path
            for name in ("student_id", "note_id", "config_id", "conv_id", "message_id"):
                path = path.replace("{" + name + "}", "1")
            assert visitor.request(method, path, json={}).status_code == 401, (method, path)
            checked += 1
    assert checked > 30
    assert visitor.get("/openapi.json").status_code == 404
    assert visitor.get("/docs").status_code == 404


def test_create_password_log_out_and_in(visitor):
    status = lambda: visitor.get("/login").json()["data"]
    assert status() == {"has_password": False, "logged_in": False}
    assert visitor.post("/login", json={"password": "anything"}).status_code == 403
    assert visitor.put("/login", json={"password": "short"}).status_code == 422

    response = visitor.put("/login", json={"password": PASSWORD})
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie
    assert status() == {"has_password": True, "logged_in": True}
    assert visitor.get("/students").status_code == 200

    # The old cookie doesn't work after logging out, even if someone kept it.
    token = visitor.cookies[security.COOKIE]
    visitor.delete("/login")
    assert status() == {"has_password": True, "logged_in": False}
    thief = another_browser()
    thief.cookies.set(security.COOKIE, token)
    assert thief.get("/students").status_code == 401

    assert visitor.post("/login", json={"password": PASSWORD}).status_code == 200
    assert visitor.get("/students").status_code == 200


def test_changing_the_password(client):
    other = another_browser()
    other.post("/login", json={"password": PASSWORD})
    assert other.get("/students").status_code == 200

    # The first password can't be created again, it needs the current one.
    new = "battery staple"
    assert another_browser().put("/login", json={"password": new}).status_code == 403
    wrong = {"password": new, "current_password": "nope"}
    assert client.put("/login", json=wrong).status_code == 403

    assert client.put("/login", json={"password": new, "current_password": PASSWORD}).status_code == 200
    assert client.get("/students").status_code == 200
    assert other.get("/students").status_code == 401
    assert other.post("/login", json={"password": PASSWORD}).status_code == 403
    assert other.post("/login", json={"password": new}).status_code == 200


def test_too_many_wrong_passwords_pause_the_login(client, monkeypatch):
    guesser = another_browser()
    for _ in range(5):
        assert guesser.post("/login", json={"password": "guess"}).status_code == 403
    blocked = guesser.post("/login", json={"password": PASSWORD})
    assert blocked.status_code == 429

    # Someone already logged in can keep working, and the pause ends.
    assert client.get("/students").status_code == 200
    now = time.monotonic()
    monkeypatch.setattr(security.time, "monotonic", lambda: now + 61)
    assert guesser.post("/login", json={"password": PASSWORD}).status_code == 200


def test_sessions_expire(client):
    with db_manager.get_db_ctxt() as db:
        db.execute("UPDATE sessions SET Expires = ?", (time.time() - 1,))
    assert client.get("/students").status_code == 401


def test_password_and_session_are_not_readable_in_the_database(client):
    content = db_manager.DB_PATH.read_bytes()
    assert PASSWORD.encode() not in content
    assert client.cookies[security.COOKIE].encode() not in content
    if os.name != "nt":  # Windows has no such permissions
        assert db_manager.DB_PATH.stat().st_mode & 0o077 == 0


##############################
# Other websites
##############################


def test_other_addresses_are_refused(client):
    assert client.get("/login", headers={"host": "evil.example"}).status_code == 400
    assert client.get("/login", headers={"host": "localhost:8000"}).status_code == 200


@pytest.mark.parametrize(
    "headers",
    [
        {"sec-fetch-site": "cross-site"},
        {"sec-fetch-site": "same-site"},  # another app on this computer
        {"origin": "https://evil.example"},
        {"origin": "http://127.0.0.1:3000"},
        {"origin": "null"},
    ],
)
def test_changes_from_other_sites_are_refused(client, headers):
    assert client.post("/conversations/new", headers=headers).status_code == 403
    assert client.get("/conversations").json()["conversations"] == []


def test_changes_from_the_app_itself_are_fine(client):
    for headers in ({"sec-fetch-site": "same-origin"}, {"origin": "http://127.0.0.1"}):
        assert client.post("/conversations/new", headers=headers).status_code == 201


def test_responses_are_protected(client):
    for path in ("/students", "/"):
        headers = client.get(path).headers
        assert "default-src 'self'" in headers["content-security-policy"]
        assert "unsafe" not in headers["content-security-policy"]
        assert headers["x-content-type-options"] == "nosniff"
    assert client.get("/students").headers["cache-control"] == "no-store"


##############################
# Saved keys
##############################


@pytest.mark.parametrize("has_store", [True, False])
def test_saved_keys_are_encrypted(client, has_store):
    if not has_store:
        keyring.set_keyring(NoStore())
    client.post("/configs/new", json=CONFIG)
    client.put("/email-config", json=EMAIL_CONFIG)

    content = db_manager.DB_PATH.read_bytes()
    assert b"sk-top-secret" not in content
    assert EMAIL_CONFIG["password"].encode() not in content
    with db_manager.get_db_ctxt() as db:
        assert security.decrypt(db.execute("SELECT Key FROM config").fetchone()[0]) == "sk-top-secret"

    file = security.key_file()
    assert file.exists() != has_store
    if not has_store and os.name != "nt":
        assert file.stat().st_mode & 0o077 == 0


def test_a_lost_encryption_key_asks_for_the_key_again(client):
    config_id = client.post("/configs/new", json=CONFIG).json()["data"]["Id"]
    conv_id = client.post("/conversations/new").json()["id"]
    keyring.get_keyring().saved.clear()
    body = {"message": "hi", "config_id": config_id}
    response = client.post(f"/conversations/{conv_id}/send-message", json=body)
    assert response.status_code == 409
    assert "Enter it again" in response.json()["detail"]


def test_a_locked_store_never_replaces_the_key(client, monkeypatch):
    """A store that can't be read right now may still hold the key, so it must not be overwritten."""
    client.post("/configs/new", json=CONFIG)
    store = keyring.get_keyring()
    before = dict(store.saved)

    def locked(service, username):
        raise keyring.errors.KeyringLocked("locked")

    with monkeypatch.context() as patch:
        patch.setattr(store, "get_password", locked)
        client.post("/configs/new", json={**CONFIG, "key": "second"})
    assert keyring.get_keyring().saved == before
    keys = [row for row in sqlite3.connect(db_manager.DB_PATH).execute("SELECT Key FROM config")]
    assert [security.decrypt(key) for (key,) in keys] == ["sk-top-secret", "second"]


def test_tests_never_use_the_real_database(monkeypatch):
    monkeypatch.undo()
    assert db_manager.ROOT not in db_manager.DB_PATH.parents
