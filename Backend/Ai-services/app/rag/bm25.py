"""Persistent SQLite FTS5 BM25 lexical index for Hybrid RAG."""
import re
import sqlite3
import threading
from pathlib import Path
from typing import Any

from app.config import DATA_DIR

FTS_DB_PATH = Path(DATA_DIR) / "rag_fts.sqlite"
_LOCK = threading.Lock()
_TOKEN_RE = re.compile(r"[A-Za-z0-9_]{2,}")


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(FTS_DB_PATH), check_same_thread=False)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
            chunk_id UNINDEXED,
            user_id UNINDEXED,
            file_id UNINDEXED,
            chunk_order UNINDEXED,
            text,
            tokenize='porter unicode61'
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS chunks_meta (
            chunk_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            file_id TEXT NOT NULL,
            page INTEGER,
            chunk_order INTEGER,
            char_start INTEGER,
            char_end INTEGER,
            line_start INTEGER,
            line_end INTEGER,
            kind TEXT,
            table_name TEXT,
            text TEXT NOT NULL
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_chunks_meta_uf ON chunks_meta(user_id, file_id)")
    return conn


def _fts_query(query: str) -> str:
    tokens = []
    seen = set()
    for tok in _TOKEN_RE.findall((query or "").lower()):
        if tok not in seen:
            seen.add(tok)
            tokens.append(f'"{tok}"')
        if len(tokens) >= 16:
            break
    return " OR ".join(tokens)


def replace_file_chunks(user_id: str, file_id: str, chunks: list[dict[str, Any]]) -> None:
    import hashlib

    ns = hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:8]
    with _LOCK:
        conn = _connect()
        try:
            conn.execute("DELETE FROM chunks_fts WHERE user_id = ? AND file_id = ?", (user_id, file_id))
            conn.execute("DELETE FROM chunks_meta WHERE user_id = ? AND file_id = ?", (user_id, file_id))
            for idx, c in enumerate(chunks):
                cid = f"{ns}:{file_id}:{idx}"
                text = str(c.get("text") or "")
                conn.execute(
                    "INSERT INTO chunks_fts (chunk_id, user_id, file_id, chunk_order, text) VALUES (?, ?, ?, ?, ?)",
                    (cid, user_id, file_id, idx, text),
                )
                conn.execute(
                    """
                    INSERT OR REPLACE INTO chunks_meta
                    (chunk_id, user_id, file_id, page, chunk_order, char_start, char_end, line_start, line_end, kind, table_name, text)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        cid,
                        user_id,
                        file_id,
                        c.get("page"),
                        idx,
                        c.get("char_start"),
                        c.get("char_end"),
                        c.get("line_start"),
                        c.get("line_end"),
                        c.get("kind") or "text",
                        c.get("table_name") or "",
                        text,
                    ),
                )
            conn.commit()
        finally:
            conn.close()


def has_file(user_id: str, file_id: str) -> bool:
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                "SELECT 1 FROM chunks_meta WHERE user_id = ? AND file_id = ? LIMIT 1",
                (user_id, file_id),
            ).fetchone()
            return row is not None
        finally:
            conn.close()


def delete_file(user_id: str, file_id: str) -> None:
    with _LOCK:
        conn = _connect()
        try:
            conn.execute("DELETE FROM chunks_fts WHERE user_id = ? AND file_id = ?", (user_id, file_id))
            conn.execute("DELETE FROM chunks_meta WHERE user_id = ? AND file_id = ?", (user_id, file_id))
            conn.commit()
        finally:
            conn.close()


def search_bm25(
    user_id: str,
    file_ids: list[str],
    query: str,
    k: int = 18,
) -> list[dict[str, Any]]:
    if not file_ids or k <= 0:
        return []
    fts_expr = _fts_query(query)
    if not fts_expr:
        return []

    placeholders = ",".join("?" for _ in file_ids)
    with _LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                f"""
                SELECT
                    m.chunk_id,
                    m.user_id,
                    m.file_id,
                    m.page,
                    m.chunk_order,
                    m.char_start,
                    m.char_end,
                    m.line_start,
                    m.line_end,
                    m.kind,
                    m.table_name,
                    m.text,
                    bm25(chunks_fts) AS raw_bm25
                FROM chunks_fts
                JOIN chunks_meta m ON m.chunk_id = chunks_fts.chunk_id
                WHERE chunks_fts MATCH ?
                  AND chunks_fts.user_id = ?
                  AND chunks_fts.file_id IN ({placeholders})
                ORDER BY raw_bm25 ASC
                LIMIT ?
                """,
                [fts_expr, user_id, *file_ids, int(k)],
            ).fetchall()
        finally:
            conn.close()

    out = []
    for r in rows:
        # FTS5 bm25() is lower-is-better (negative); invert cleanly into positive score
        raw = float(r[12]) if r[12] is not None else 0.0
        pos_score = round(1.0 / (1.0 + max(0.0, 1.0 + raw)) if raw < 0 else max(0.0, -raw), 4)
        out.append(
            {
                "chunk_id": r[0],
                "user_id": r[1],
                "file_id": r[2],
                "page": r[3],
                "order": r[4],
                "char_start": r[5],
                "char_end": r[6],
                "line_start": r[7],
                "line_end": r[8],
                "kind": r[9] or "text",
                "table_name": r[10] or "",
                "text": r[11],
                "bm25_score": pos_score,
                "raw_bm25": round(raw, 4),
            }
        )
    return out
