"""
Login, protection against other websites, and encryption of the saved keys.
There is one password, because the app is for one teacher.
"""
import netifaces
import hashlib
import os
import secrets
import sqlite3
import threading
import time
from collections import deque
from urllib.parse import urlsplit

import keyring
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from keyring.errors import KeyringError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from internal import db_manager

COOKIE = "student_tracker_session"
SESSION_SECONDS = 30 * 24 * 60 * 60
MAX_TRIES = 5
TRY_SECONDS = 60
DEV = os.environ.get("TRACKER_DEV") == "1"


##############################
# Password
##############################


def hash_password(password: str, salt: bytes | None = None):
    # scrypt is slow and needs a lot of memory on purpose, so guessing is expensive
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=2**27)
    return f"{salt.hex()}${digest.hex()}"


def is_password(password: str, saved: str):
    salt = bytes.fromhex(saved.split("$")[0])
    return secrets.compare_digest(hash_password(password, salt), saved)


last_tries = deque(maxlen=MAX_TRIES)  # when each of the last wrong passwords was entered


def check_password(db: sqlite3.Connection, password: str):
    now = time.monotonic()
    if len(last_tries) == MAX_TRIES and now - last_tries[0] < TRY_SECONDS:
        raise HTTPException(status_code=429, detail="Too many wrong passwords. Try again in a minute")
    last_tries.append(now)  # before the slow check below, so many tries at once are counted too

    row = db.execute("SELECT Password FROM login").fetchone()
    if not row or not is_password(password, row["Password"]):
        raise HTTPException(status_code=403, detail="Wrong password")
    last_tries.clear()


##############################
# Sessions
##############################


def hash_token(token: str):
    return hashlib.sha256(token.encode()).hexdigest()


def start_session(db: sqlite3.Connection):
    token = secrets.token_urlsafe(32)
    db.execute("DELETE FROM sessions WHERE Expires < ?", (time.time(),))
    db.execute(
        "INSERT INTO sessions (Token, Expires) VALUES (?, ?)",
        (hash_token(token), time.time() + SESSION_SECONDS),
    )
    return token


def is_logged_in(db: sqlite3.Connection, request: Request):
    token = request.cookies.get(COOKIE, "")
    row = db.execute(
        "SELECT 1 FROM sessions WHERE Token = ? AND Expires > ?", (hash_token(token), time.time())
    ).fetchone()
    return row is not None


def check_login(request: Request):
    """Runs before every route, so a new route is protected without doing anything."""
    if request.url.path == "/login":
        return
    with db_manager.get_db_ctxt() as db:
        if not is_logged_in(db, request):
            raise HTTPException(status_code=401, detail="Log in first")


##############################
# Other websites
##############################


def is_from_elsewhere(request: Request):
    """Whether another website, or another app on this computer, sent this request."""
    site = request.headers.get("sec-fetch-site")
    if site is not None:
        return site not in ("same-origin", "none")
    origin = request.headers.get("origin")
    return origin is not None and urlsplit(origin).netloc != request.headers.get("host")


async def guard(request: Request, call_next):
    if request.method not in ("GET", "HEAD", "OPTIONS") and is_from_elsewhere(request):
        return JSONResponse({"detail": "Requests from other sites are not allowed"}, 403)

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    # pages can be kept but have to be checked again, records are never kept by the browser
    response.headers["Cache-Control"] = "no-cache" if "etag" in response.headers else "no-store"
    if not (DEV and request.url.path == "/docs"):
        # only our own scripts can run, and no other site can show this one inside it
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; object-src 'none';"
            " base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        )
    return response


def protect(app: FastAPI):
    app.middleware("http")(guard)
    # stops a website from pointing its own address at this computer
    allowed_hosts=["127.0.0.1", "localhost"]
    # default gateway wildcard (e.g. "192.168.1.1" -> "192.168.1.*")
    if os.environ.get("TRACKER_LAN") == "1":
        gateway = list(netifaces.gateways()["default"].values())[0][0].split(".") # sorry
        gateway.pop()
        allowed_lan_ips = [".".join(gateway + [str(i)]) for i in range(1,255)]
        allowed_hosts.extend(allowed_lan_ips)
        print(f"WARNING:  Listening on LAN devices is enabled")

    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)


##############################
# Saved keys
##############################

SERVICE = "student-tracker"
KEY_NAME = "encryption-key"
PREFIX = "enc:"
key_lock = threading.Lock()


def key_file():
    return db_manager.DB_PATH.with_name("secret.key")


def find_keys():
    """The encryption keys that exist, and whether the system's password store works."""
    keys, store_works = [], True
    try:
        if key := keyring.get_password(SERVICE, KEY_NAME):
            keys.append(key)
    except (KeyringError, OSError):
        store_works = False
    if key_file().exists():
        keys.append(key_file().read_text().strip())
    return keys, store_works


def make_key(store_works: bool):
    key = Fernet.generate_key().decode()
    if store_works:
        try:
            keyring.set_password(SERVICE, KEY_NAME, key)
            if keyring.get_password(SERVICE, KEY_NAME) == key:
                return key
        except (KeyringError, OSError):
            pass
    # no password store on this computer, so use a file that only this account can read
    with open(os.open(key_file(), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        file.write(key)
    return key


def encrypt(text: str):
    with key_lock:
        keys, store_works = find_keys()
        key = keys[0] if keys else make_key(store_works)
    return PREFIX + Fernet(key).encrypt(text.encode()).decode()


def decrypt(text: str):
    keys, _ = find_keys()
    try:
        return MultiFernet([Fernet(key) for key in keys]).decrypt(text[len(PREFIX) :]).decode()
    except (InvalidToken, ValueError) as e:  # ValueError: there are no keys
        raise HTTPException(
            status_code=409, detail="The saved key can't be read here. Enter it again in settings"
        ) from e
