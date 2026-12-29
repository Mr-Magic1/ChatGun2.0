"""Persistent DuckDB table registry for CSV / TSV / Excel RAG files.

Structured spreadsheets are stored as queryable SQL tables in DuckDB instead
of naive text chunks. All queries executed through `query_tables()` are
strictly restricted to read-only SELECT/WITH/DESCRIBE/SUMMARIZE statements.
"""
import hashlib
import io
import re
import threading
from pathlib import Path
from typing import Any

import duckdb
import pandas as pd

from app.config import DATA_DIR
from app.logging_utils import get_logger

logger = get_logger("rag.tables")

DUCKDB_PATH = Path(DATA_DIR) / "tables.duckdb"
_LOCK = threading.Lock()
_SAFE_IDENT = re.compile(r"[^a-zA-Z0-9_]+")
_FORBIDDEN_SQL = re.compile(
    r"\b(?:INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|REPLACE|TRUNCATE|COPY|ATTACH|DETACH|EXPORT|IMPORT|"
    r"PRAGMA|CALL|LOAD|INSTALL|READ_CSV|READ_CSV_AUTO|READ_PARQUET|READ_JSON|READ_JSON_AUTO|"
    r"READ_NDJSON|READ_NDJSON_AUTO|READ_TEXT|READ_BLOB|READ_XLSX|ST_READ|SQLITE_SCAN|POSTGRES_SCAN|"
    r"GLOB|_RAG_TABLES|INFORMATION_SCHEMA|PG_CATALOG|DUCKDB_TABLES|DUCKDB_SCHEMAS|DUCKDB_VIEWS)\b",
    re.IGNORECASE,
)


def _connect() -> duckdb.DuckDBPyConnection:
    conn = duckdb.connect(str(DUCKDB_PATH))
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS _rag_tables (
            table_name VARCHAR PRIMARY KEY,
            user_id VARCHAR NOT NULL,
            file_id VARCHAR NOT NULL,
            filename VARCHAR NOT NULL,
            sheet_name VARCHAR NOT NULL,
            row_count BIGINT NOT NULL,
            columns_json VARCHAR NOT NULL
        )
        """
    )
    return conn


def _sanitize_ident(raw: str, fallback: str = "sheet") -> str:
    cleaned = _SAFE_IDENT.sub("_", (raw or "").strip().lower()).strip("_")
    return (cleaned or fallback)[:40]


def _quote_ident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def _load_dataframes(data: bytes, filename: str) -> list[tuple[str, pd.DataFrame]]:
    ext = Path(filename or "").suffix.lower()
    if ext == ".csv":
        return [("data", pd.read_csv(io.BytesIO(data)))]
    if ext == ".tsv":
        return [("data", pd.read_csv(io.BytesIO(data), sep="\t"))]
    if ext in (".xlsx", ".xls"):
        sheets = pd.read_excel(io.BytesIO(data), sheet_name=None)
        return [(str(name), df) for name, df in sheets.items() if not df.empty]
    raise ValueError(f"Unsupported tabular file format: {ext or 'unknown'}")


def register_tabular_file(
    user_id: str,
    file_id: str,
    data: bytes,
    filename: str,
) -> dict[str, Any]:
    """Load CSV/TSV/Excel into persistent DuckDB table(s) and return schema summaries."""
    frames = _load_dataframes(data, filename)
    if not frames:
        raise ValueError("Spreadsheet contains no non-empty tables or sheets.")

    short_id = hashlib.sha256(f"{user_id}:{file_id}".encode("utf-8")).hexdigest()[:12]
    registered: list[dict[str, Any]] = []

    with _LOCK:
        conn = _connect()
        try:
            # Remove any previously registered tables for this file_id
            old_rows = conn.execute(
                "SELECT table_name FROM _rag_tables WHERE user_id = ? AND file_id = ?",
                [user_id, file_id],
            ).fetchall()
            for (old_name,) in old_rows:
                conn.execute(f"DROP TABLE IF EXISTS {_quote_ident(old_name)}")
            conn.execute(
                "DELETE FROM _rag_tables WHERE user_id = ? AND file_id = ?",
                [user_id, file_id],
            )

            import json

            for idx, (sheet_name, df) in enumerate(frames, 1):
                safe_sheet = _sanitize_ident(sheet_name, f"s{idx}")
                table_name = f"tbl_{short_id}_{idx}_{safe_sheet}"
                conn.register("_tmp_df", df)
                try:
                    conn.execute(
                        f"CREATE OR REPLACE TABLE {_quote_ident(table_name)} AS SELECT * FROM _tmp_df"
                    )
                finally:
                    conn.unregister("_tmp_df")

                col_info = [
                    {"name": str(col), "dtype": str(dtype)}
                    for col, dtype in zip(df.columns, df.dtypes)
                ]
                row_count = int(len(df))
                conn.execute(
                    """
                    INSERT INTO _rag_tables (table_name, user_id, file_id, filename, sheet_name, row_count, columns_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    [table_name, user_id, file_id, filename, sheet_name, row_count, json.dumps(col_info)],
                )

                sample = df.head(5).fillna("").astype(str).to_dict(orient="records")
                registered.append(
                    {
                        "table_name": table_name,
                        "sheet_name": sheet_name,
                        "row_count": row_count,
                        "columns": col_info,
                        "sample_rows": sample,
                    }
                )
        finally:
            conn.close()

    return {"tables": registered, "table_names": [t["table_name"] for t in registered]}


def list_tables_for_files(user_id: str, file_ids: list[str]) -> list[dict[str, Any]]:
    if not file_ids:
        return []
    import json

    placeholders = ",".join("?" for _ in file_ids)
    with _LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                f"""
                SELECT table_name, file_id, filename, sheet_name, row_count, columns_json
                FROM _rag_tables
                WHERE user_id = ? AND file_id IN ({placeholders})
                ORDER BY table_name
                """,
                [user_id, *file_ids],
            ).fetchall()
        finally:
            conn.close()
    return [
        {
            "table_name": r[0],
            "file_id": r[1],
            "filename": r[2],
            "sheet_name": r[3],
            "row_count": r[4],
            "columns": json.loads(r[5] or "[]"),
        }
        for r in rows
    ]


def delete_tables_for_file(user_id: str, file_id: str) -> int:
    with _LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT table_name FROM _rag_tables WHERE user_id = ? AND file_id = ?",
                [user_id, file_id],
            ).fetchall()
            for (name,) in rows:
                conn.execute(f"DROP TABLE IF EXISTS {_quote_ident(name)}")
            conn.execute(
                "DELETE FROM _rag_tables WHERE user_id = ? AND file_id = ?",
                [user_id, file_id],
            )
            return len(rows)
        finally:
            conn.close()


def format_table_schema_text(table_meta: dict[str, Any], filename: str) -> str:
    cols = ", ".join(f"{c['name']} ({c['dtype']})" for c in table_meta.get("columns", []))
    lines = [
        f"DuckDB Table: {table_meta['table_name']} (file: {filename}, sheet: {table_meta['sheet_name']})",
        f"Rows: {table_meta['row_count']}",
        f"Columns: {cols}",
    ]
    samples = table_meta.get("sample_rows") or []
    if samples:
        headers = [c["name"] for c in table_meta.get("columns", [])]
        lines.append("Sample rows:")
        lines.append("| " + " | ".join(headers) + " |")
        lines.append("| " + " | ".join("---" for _ in headers) + " |")
        for row in samples[:5]:
            lines.append("| " + " | ".join(str(row.get(h, ""))[:60] for h in headers) + " |")
    return "\n".join(lines)


def query_tables(user_id: str, file_ids: list[str], sql: str, limit: int = 100) -> dict[str, Any]:
    """Run a strictly read-only SQL query scoped to tables owned by user_id & file_ids."""
    cleaned = (sql or "").strip().rstrip(";").strip()
    if not cleaned:
        raise ValueError("SQL query is required.")
    if ";" in cleaned:
        raise ValueError("Only a single read-only SQL statement is allowed.")
    if not re.match(r"^(?:SELECT|WITH|DESCRIBE|SUMMARIZE)\b", cleaned, re.IGNORECASE):
        raise ValueError("Only SELECT, WITH, DESCRIBE, or SUMMARIZE queries are allowed.")
    if _FORBIDDEN_SQL.search(cleaned):
        raise ValueError("Query contains disallowed DDL/DML or external file function.")

    allowed = list_tables_for_files(user_id, file_ids)
    allowed_names = {t["table_name"].lower() for t in allowed}
    if not allowed_names:
        raise ValueError("No DuckDB tables are registered for the selected files.")

    # Ensure every referenced tbl_* identifier belongs to the user's allowed file_ids
    referenced = set(m.lower() for m in re.findall(r"\btbl_[a-z0-9_]+\b", cleaned, re.IGNORECASE))
    unauthorized = referenced - allowed_names
    if unauthorized:
        raise ValueError(f"Access denied for table(s): {', '.join(sorted(unauthorized))}")

    max_rows = max(1, min(int(limit or 100), 500))
    with _LOCK:
        conn = _connect()
        try:
            try:
                conn.execute("SET enable_external_access = false")
            except Exception:
                pass
            cur = conn.execute(cleaned)
            cols = [d[0] for d in cur.description] if cur.description else []
            rows = cur.fetchmany(max_rows)
            records = [
                {col: (None if v is None else v if isinstance(v, (int, float, bool, str)) else str(v)) for col, v in zip(cols, row)}
                for row in rows
            ]
        finally:
            conn.close()

    return {
        "columns": cols,
        "rows": records,
        "row_count": len(records),
        "truncated": len(records) >= max_rows,
        "available_tables": [t["table_name"] for t in allowed],
    }
