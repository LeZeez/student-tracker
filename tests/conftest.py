"""Point everything at an empty temporary folder before any test runs, so no test can reach real data."""

import tempfile
from pathlib import Path

from internal import agent, db_manager

SAFE = Path(tempfile.mkdtemp(prefix="student-tracker-tests-"))
db_manager.DB_PATH = SAFE / "database.db"
agent.PROMPT_PATH = SAFE / "PROMPT.md"
