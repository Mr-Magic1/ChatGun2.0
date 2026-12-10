import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4


BASE_DIR = Path(__file__).resolve().parents[1]
DB_PATH = BASE_DIR / "chat_history.sqlite3"
CHECKPOINT_DB_PATH = BASE_DIR / "chatgun_checkpoints.sqlite"


def get_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def initialize_chat_history():
    with get_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS threads (
                thread_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS messages (
                message_id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                intent TEXT,
                file_type TEXT,
                file_id TEXT,
                file_url TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
            )
        """)
        conn.execute("""
            CREATE INDEX IF NOT EXISTS idx_messages_thread_created
            ON messages(thread_id, created_at)
        """)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _make_title_from_text(text: str | None) -> str:
    cleaned = " ".join((text or "").split()).strip()
    if not cleaned:
        return "New Chat"
    if len(cleaned) <= 50:
        return cleaned
    return cleaned[:47].rstrip() + "..."


def create_or_touch_thread(thread_id: str, seed_text: str | None = None, title: str | None = None) -> dict:
    now = _now_iso()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM threads WHERE thread_id = ?",
            (thread_id,),
        ).fetchone()
        if existing:
            conn.execute(
                "UPDATE threads SET updated_at = ? WHERE thread_id = ?",
                (now, thread_id),
            )
            row = conn.execute(
                "SELECT * FROM threads WHERE thread_id = ?",
                (thread_id,),
            ).fetchone()
            return dict(row)

        resolved_title = (title or "").strip() or _make_title_from_text(seed_text)
        conn.execute(
            """
            INSERT INTO threads (thread_id, title, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            """,
            (thread_id, resolved_title, now, now),
        )
        row = conn.execute(
            "SELECT * FROM threads WHERE thread_id = ?",
            (thread_id,),
        ).fetchone()
        return dict(row)


def add_message(
    thread_id: str,
    role: str,
    content: str,
    intent: str | None = None,
    file_type: str | None = None,
    file_id: str | None = None,
    file_url: str | None = None,
) -> dict:
    now = _now_iso()
    message_id = uuid4().hex
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT thread_id FROM threads WHERE thread_id = ?",
            (thread_id,),
        ).fetchone()
        if not existing:
            conn.execute(
                """
                INSERT INTO threads (thread_id, title, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (thread_id, _make_title_from_text(content if role == "user" else None), now, now),
            )
        else:
            conn.execute(
                "UPDATE threads SET updated_at = ? WHERE thread_id = ?",
                (now, thread_id),
            )

        conn.execute(
            """
            INSERT INTO messages (
                message_id, thread_id, role, content, intent, file_type, file_id, file_url, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (message_id, thread_id, role, content, intent, file_type, file_id, file_url, now),
        )

        row = conn.execute(
            "SELECT * FROM messages WHERE message_id = ?",
            (message_id,),
        ).fetchone()
        return dict(row)


def list_threads() -> list[dict]:
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                t.thread_id,
                t.title,
                t.created_at,
                t.updated_at,
                COUNT(m.message_id) AS message_count,
                (
                    SELECT m2.content
                    FROM messages m2
                    WHERE m2.thread_id = t.thread_id
                    ORDER BY m2.created_at DESC, m2.rowid DESC
                    LIMIT 1
                ) AS last_message
            FROM threads t
            LEFT JOIN messages m ON m.thread_id = t.thread_id
            GROUP BY t.thread_id
            ORDER BY t.updated_at DESC
            """
        ).fetchall()
    return [dict(row) for row in rows]


def get_thread_with_messages(thread_id: str) -> dict | None:
    with get_connection() as conn:
        thread = conn.execute(
            "SELECT * FROM threads WHERE thread_id = ?",
            (thread_id,),
        ).fetchone()
        if not thread:
            return None
        messages = conn.execute(
            """
            SELECT * FROM messages
            WHERE thread_id = ?
            ORDER BY created_at ASC, rowid ASC
            """,
            (thread_id,),
        ).fetchall()
    result = dict(thread)
    result["messages"] = [dict(m) for m in messages]
    result["message_count"] = len(result["messages"])
    return result


def rename_thread(thread_id: str, title: str) -> dict | None:
    clean_title = title.strip()
    if not clean_title:
        raise ValueError("Thread title cannot be empty")
    now = _now_iso()
    with get_connection() as conn:
        cursor = conn.execute(
            "UPDATE threads SET title = ?, updated_at = ? WHERE thread_id = ?",
            (clean_title, now, thread_id),
        )
        if cursor.rowcount == 0:
            return None
        row = conn.execute(
            "SELECT * FROM threads WHERE thread_id = ?",
            (thread_id,),
        ).fetchone()
    return dict(row)


def delete_thread_checkpoints(thread_id: str) -> None:
    if not CHECKPOINT_DB_PATH.exists():
        return
    with sqlite3.connect(CHECKPOINT_DB_PATH) as conn:
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall()
        }
        if "writes" in tables:
            conn.execute("DELETE FROM writes WHERE thread_id = ?", (thread_id,))
        if "checkpoints" in tables:
            conn.execute("DELETE FROM checkpoints WHERE thread_id = ?", (thread_id,))


def delete_thread(thread_id: str) -> bool:
    with get_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM threads WHERE thread_id = ?",
            (thread_id,),
        )
        deleted = cursor.rowcount > 0
    if deleted:
        delete_thread_checkpoints(thread_id)
    return deleted


initialize_chat_history()
