"""
Thread ownership store.

Persists thread_id ↔ user_id mappings in a lightweight SQLite database
so the backend can verify that only the user who created a thread may
resume or read it.
"""

import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path

THREADS_DB = Path(__file__).resolve().parents[1] / "assets" / "threads.db"


def _get_conn() -> sqlite3.Connection:
    """Return a module-level connection, creating the table on first call."""
    conn = sqlite3.connect(str(THREADS_DB), check_same_thread=False)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS threads (
            thread_id   TEXT PRIMARY KEY,
            user_id     TEXT NOT NULL,
            created_at  TEXT NOT NULL
        )
    """)
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_threads_user_id
        ON threads (user_id)
    """)
    conn.commit()
    return conn


_conn = _get_conn()


def create_thread(user_id: str) -> str:
    """Create a new thread owned by *user_id* and return its thread_id."""
    thread_id = str(uuid.uuid4())
    _conn.execute(
        "INSERT INTO threads (thread_id, user_id, created_at) VALUES (?, ?, ?)",
        (thread_id, user_id, datetime.now(timezone.utc).isoformat()),
    )
    _conn.commit()
    return thread_id


def verify_thread_owner(thread_id: str, user_id: str) -> bool:
    """Return True only if *thread_id* belongs to *user_id*."""
    row = _conn.execute(
        "SELECT 1 FROM threads WHERE thread_id = ? AND user_id = ?",
        (thread_id, user_id),
    ).fetchone()
    return row is not None


def list_user_threads(user_id: str) -> list[dict]:
    """Return every thread belonging to *user_id*, newest first."""
    rows = _conn.execute(
        "SELECT thread_id, created_at FROM threads WHERE user_id = ? ORDER BY created_at DESC",
        (user_id,),
    ).fetchall()
    return [{"thread_id": r[0], "created_at": r[1]} for r in rows]
