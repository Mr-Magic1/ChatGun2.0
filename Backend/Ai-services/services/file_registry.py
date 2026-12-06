
import sqlite3
from pathlib import Path
from uuid import uuid4
from datetime import datetime, timezone


BASE_DIR = Path(__file__).resolve().parents[1]
DB_PATH = BASE_DIR / "file_metadata.sqlite3"


def get_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def initialize_file_registry():
    with get_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS files (
                file_id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                file_type TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                created_at TEXT NOT NULL
            )
        """)

def register_file(path: Path) -> str:
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(f"Generated file not found: {path}")
    file_id = uuid4().hex

    metadata = {
        "file_id": file_id,
        "filename": path.name,
        "file_type": path.suffix.lower().lstrip("."),
        "file_size": path.stat().st_size,
        "created_at": datetime.now(timezone.utc).isoformat()
    }

    with get_connection() as conn:
        conn.execute("""
            INSERT INTO files ( file_id, filename,  file_type,  file_size, created_at  ) VALUES (?, ?, ?, ?, ?)  """, (
            metadata["file_id"],
            metadata["filename"],
            metadata["file_type"],
            metadata["file_size"],
            metadata["created_at"]
        ))

    return file_id


def get_file(file_id: str):
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM files WHERE file_id = ?",(file_id,)).fetchone()

    return dict(row) if row else None

def get_all_files():
    with get_connection() as conn:
        rows = conn.execute( "SELECT * FROM files ORDER BY created_at DESC"  ).fetchall()

    return [dict(row) for row in rows]


def delete_file_record(file_id: str):
    with get_connection() as conn:
        cursor = conn.execute( "DELETE FROM files WHERE file_id = ?", (file_id,) )
    return cursor.rowcount > 0


# Initialize database and table
initialize_file_registry()
