import os
import sqlite3
from pathlib import Path
from contextlib import contextmanager

ROOT = Path(__file__).parent.parent
DB_PATH = ROOT / "database" / "database.db"

ALLOWED_COLUMNS = {"id", "name", "email", "number"}

def create_db():
    # the folder is not in git, so a fresh clone doesn't have it
    DB_PATH.parent.mkdir(exist_ok=True)
    with sqlite3.connect(DB_PATH) as conn:
        cursor = conn.cursor()
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS students (
            Id INTEGER PRIMARY KEY,
            Name TEXT NOT NULL,
            Email TEXT NOT NULL,
            Number TEXT)
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS config (
            Id INTEGER PRIMARY KEY,
            Provider TEXT NOT NULL CHECK (Provider IN ('openai', 'anthropic', 'google', 'custom-openai')),
            Model TEXT NOT NULL,
            Key TEXT NOT NULL,
            BaseUrl TEXT,
            Name TEXT NOT NULL,
            CHECK (Provider != 'custom-openai' OR BaseUrl IS NOT NULL))
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS login (
            Id INTEGER PRIMARY KEY CHECK (Id = 1),
            Password TEXT NOT NULL)
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sessions (
            Token TEXT PRIMARY KEY,
            Expires REAL NOT NULL)
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS email_config (
            Id INTEGER PRIMARY KEY CHECK (Id = 1),
            Email TEXT NOT NULL,
            Password TEXT NOT NULL,
            Host TEXT NOT NULL,
            Port INTEGER NOT NULL)
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS conversations (
            Id INTEGER PRIMARY KEY,
            title TEXT NOT NULL DEFAULT 'Untitled',
            Timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS messages (
            Id INTEGER PRIMARY KEY,
            ConvId INTEGER NOT NULL,
            Message TEXT NOT NULL,
            Timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS notes (
            Id INTEGER PRIMARY KEY,
            StudentId INTEGER REFERENCES students(Id) ON DELETE CASCADE,
            Title TEXT NOT NULL,
            Content TEXT,
            Timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS emails (
            Id INTEGER PRIMARY KEY,
            Subject TEXT NOT NULL,
            Body TEXT NOT NULL,
            ByAssistant INTEGER NOT NULL,
            Timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)
        """)
        # the name and address are kept as they were, even if the student is deleted later
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS email_recipients (
            EmailId INTEGER NOT NULL REFERENCES emails(Id) ON DELETE CASCADE,
            StudentId INTEGER REFERENCES students(Id) ON DELETE SET NULL,
            Name TEXT NOT NULL,
            Email TEXT NOT NULL,
            Error TEXT,
            UNIQUE (EmailId, StudentId))
        """)
        conn.commit()
    os.chmod(DB_PATH, 0o600)  # only this account can read it


def get_db():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def get_db_ctxt():
    return contextmanager(get_db)()
