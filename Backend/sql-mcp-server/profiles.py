"""Multi-engine SQL connection manager (DuckDB, SQLite, PostgreSQL) with URI masking & read-only guards."""
import os
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

import duckdb

BACKEND_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DUCKDB_PATH = Path(
    os.getenv("RAG_DUCKDB_PATH", str(BACKEND_DIR / "Ai-services" / "data" / "tables.duckdb"))
)
ALLOWED_FILE_ROOTS = [
    (BACKEND_DIR / "server" / "uploads").resolve(),
    (BACKEND_DIR / "Ai-services" / "data").resolve(),
    (BACKEND_DIR / "mcp-server" / "generated").resolve(),
]
ROLLBACK_MAX_ROWS = int(os.getenv("SQL_ROLLBACK_MAX_ROWS", "500"))

_READ_ONLY_START = re.compile(
    r"^(?:SELECT|WITH|DESCRIBE|SUMMARIZE|SHOW|EXPLAIN|PRAGMA\s+TABLE_INFO)\b",
    re.IGNORECASE,
)
_WRITE_OR_DDL = re.compile(
    r"\b(?:INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|REPLACE|TRUNCATE|COPY|ATTACH|DETACH|EXPORT|IMPORT|"
    r"INSTALL|LOAD|VACUUM|GRANT|REVOKE|READ_CSV|READ_CSV_AUTO|READ_PARQUET|READ_JSON|READ_JSON_AUTO|"
    r"READ_NDJSON|READ_NDJSON_AUTO|READ_TEXT|READ_BLOB|READ_XLSX|ST_READ|SQLITE_SCAN|POSTGRES_SCAN|GLOB)\b",
    re.IGNORECASE,
)
_URI_CREDS_RE = re.compile(r"([a-zA-Z0-9+_-]+://)([^/@\s:]+):([^/@\s]+)@")
_SAFE_TABLE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]*$")


def _strip_sql_comments(sql: str) -> str:
    s = re.sub(r"/\*.*?\*/", " ", str(sql or ""), flags=re.DOTALL)
    s = re.sub(r"--[^\n]*", " ", s)
    return s.strip()


def mask_sql_uri(uri: str) -> str:
    return _URI_CREDS_RE.sub(r"\1****:****@", str(uri or ""))


def _validate_single_sql(sql: str) -> str:
    cleaned = _strip_sql_comments(sql).rstrip(";").strip()
    if not cleaned:
        raise ValueError("SQL query is required.")
    if ";" in cleaned:
        raise ValueError("Only a single SQL statement is allowed per call.")
    return cleaned


def validate_read_only_sql(sql: str) -> str:
    cleaned = _validate_single_sql(sql)
    if not _READ_ONLY_START.match(cleaned):
        raise ValueError("Only read-only SELECT, WITH, DESCRIBE, SUMMARIZE, SHOW, or EXPLAIN queries are allowed.")
    if _WRITE_OR_DDL.search(cleaned):
        raise ValueError("Read-only SQL guard blocked DDL/DML or external file-scan function.")
    return cleaned


def classify_write_sql(sql: str) -> tuple[str, str]:
    """Return (operation_name, inferred_table_name) for HITL risk classification."""
    cleaned = _validate_single_sql(sql)
    norm = re.sub(r"\s+", " ", cleaned)
    upper = norm.upper()
    if upper.startswith("DROP "):
        m = re.search(r"DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([A-Za-z0-9_.\"']+)", norm, re.IGNORECASE)
        return "sql_drop", (m.group(1).strip("\"'") if m else "unknown")
    if upper.startswith("TRUNCATE "):
        m = re.search(r"TRUNCATE\s+(?:TABLE\s+)?([A-Za-z0-9_.\"']+)", norm, re.IGNORECASE)
        return "sql_truncate", (m.group(1).strip("\"'") if m else "unknown")
    if upper.startswith("DELETE "):
        m = re.search(r"DELETE\s+FROM\s+([A-Za-z0-9_.\"']+)", norm, re.IGNORECASE)
        op = "sql_delete" if re.search(r"\bWHERE\b", upper) else "sql_delete_all"
        return op, (m.group(1).strip("\"'") if m else "unknown")
    if upper.startswith("UPDATE "):
        m = re.search(r"UPDATE\s+([A-Za-z0-9_.\"']+)", norm, re.IGNORECASE)
        op = "sql_update" if re.search(r"\bWHERE\b", upper) else "sql_update_all"
        return op, (m.group(1).strip("\"'") if m else "unknown")
    if upper.startswith("INSERT "):
        m = re.search(r"INSERT\s+INTO\s+([A-Za-z0-9_.\"']+)", norm, re.IGNORECASE)
        return "sql_insert", (m.group(1).strip("\"'") if m else "unknown")
    if upper.startswith("ALTER "):
        m = re.search(r"ALTER\s+TABLE\s+([A-Za-z0-9_.\"']+)", norm, re.IGNORECASE)
        return "sql_alter", (m.group(1).strip("\"'") if m else "unknown")
    if upper.startswith("CREATE "):
        m = re.search(r"CREATE\s+(?:TABLE|INDEX|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_.\"']+)", norm, re.IGNORECASE)
        return "sql_create", (m.group(1).strip("\"'") if m else "unknown")
    return "sql_write", "unknown"


def _json_safe(val: Any) -> Any:
    if val is None or isinstance(val, (int, float, bool, str)):
        return val
    return str(val)


def _open_postgres(uri: str):
    try:
        import psycopg

        return psycopg.connect(uri, connect_timeout=10), "psycopg"
    except ImportError:
        import psycopg2

        return psycopg2.connect(uri, connect_timeout=10), "psycopg2"


class SqlConnectionManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._profiles: dict[str, dict[str, Any]] = {
            "duckdb": {
                "profile_id": "duckdb",
                "engine": "duckdb",
                "label": "DuckDB (Uploaded CSV / Excel / Parquet)",
                "uri": str(DEFAULT_DUCKDB_PATH),
                "is_builtin": True,
            }
        }

    def register_profile(
        self,
        *,
        profile_id: str,
        engine: str,
        uri: str,
        label: str = "",
    ) -> dict[str, Any]:
        pid = str(profile_id or "").strip().lower()
        eng = str(engine or "").strip().lower()
        if not pid or pid == "duckdb":
            raise ValueError("Cannot overwrite built-in 'duckdb' profile.")
        if eng not in {"duckdb", "sqlite", "postgres", "postgresql"}:
            raise ValueError("engine must be duckdb, sqlite, or postgres.")
        if eng == "postgresql":
            eng = "postgres"
        with self._lock:
            self._profiles[pid] = {
                "profile_id": pid,
                "engine": eng,
                "label": label or pid,
                "uri": str(uri or "").strip(),
                "is_builtin": False,
            }
        return self._public_profile(self._profiles[pid])

    def remove_profile(self, profile_id: str) -> None:
        pid = str(profile_id or "").strip().lower()
        if pid == "duckdb":
            raise ValueError("Cannot remove built-in 'duckdb' profile.")
        with self._lock:
            self._profiles.pop(pid, None)

    def _get(self, profile_id: str | None) -> dict[str, Any]:
        pid = str(profile_id or "duckdb").strip().lower() or "duckdb"
        with self._lock:
            if pid not in self._profiles:
                raise ValueError(f"Unknown SQL profile '{pid}'.")
            return dict(self._profiles[pid])

    def _public_profile(self, cfg: dict[str, Any]) -> dict[str, Any]:
        return {
            "profile_id": cfg["profile_id"],
            "engine": cfg["engine"],
            "label": cfg["label"],
            "masked_uri": mask_sql_uri(cfg["uri"]) if cfg["engine"] == "postgres" else Path(cfg["uri"]).name,
            "is_builtin": bool(cfg.get("is_builtin")),
        }

    def list_profiles(self) -> list[dict[str, Any]]:
        with self._lock:
            return [self._public_profile(c) for c in self._profiles.values()]

    def _connect(self, cfg: dict[str, Any], *, read_only: bool = True):
        eng = cfg["engine"]
        uri = cfg["uri"]
        if eng == "duckdb":
            db_path = Path(uri)
            if db_path.as_posix() != ":memory:":
                db_path.parent.mkdir(parents=True, exist_ok=True)
            conn = duckdb.connect(str(db_path), read_only=read_only and db_path.exists())
            if read_only:
                try:
                    conn.execute("SET enable_external_access = false")
                except Exception:
                    pass
            return conn, "duckdb"
        if eng == "sqlite":
            raw_path = uri.replace("sqlite:///", "").replace("sqlite://", "")
            if read_only:
                from urllib.parse import quote

                resolved = Path(raw_path).resolve().as_posix()
                return sqlite3.connect(f"file:{quote(resolved, safe='/:')}?mode=ro", uri=True), "sqlite"
            return sqlite3.connect(raw_path), "sqlite"
        if eng == "postgres":
            conn, drv = _open_postgres(uri)
            if read_only:
                if drv == "psycopg":
                    conn.read_only = True
                else:
                    conn.set_session(readonly=True)
            return conn, drv
        raise ValueError(f"Unsupported engine: {eng}")

    def test_profile(self, profile_id: str | None = "duckdb") -> dict[str, Any]:
        cfg = self._get(profile_id)
        t0 = time.perf_counter()
        try:
            conn, _ = self._connect(cfg, read_only=True)
            try:
                cur = conn.cursor() if hasattr(conn, "cursor") else conn
                cur.execute("SELECT 1")
                cur.fetchone()
            finally:
                conn.close()
            return {
                "ok": True,
                "profile_id": cfg["profile_id"],
                "engine": cfg["engine"],
                "latency_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            }
        except Exception as exc:
            return {
                "ok": False,
                "profile_id": cfg["profile_id"],
                "engine": cfg["engine"],
                "error": mask_sql_uri(str(exc)),
            }

    def list_tables(self, profile_id: str | None = "duckdb") -> dict[str, Any]:
        cfg = self._get(profile_id)
        eng = cfg["engine"]
        if eng == "duckdb":
            res = self.execute_read(profile_id, "SELECT table_name FROM information_schema.tables WHERE table_schema = 'main' ORDER BY table_name", limit=200)
        elif eng == "sqlite":
            res = self.execute_read(profile_id, "SELECT name AS table_name FROM sqlite_master WHERE type='table' ORDER BY name", limit=200)
        else:
            res = self.execute_read(profile_id, "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name", limit=200)
        return {"profile_id": cfg["profile_id"], "engine": eng, "tables": [r["table_name"] for r in res["rows"]], "rows": res["rows"], "columns": res["columns"]}

    def describe_table(self, table_name: str, profile_id: str | None = "duckdb") -> dict[str, Any]:
        if not _SAFE_TABLE_RE.match(str(table_name or "").strip()):
            raise ValueError("Invalid table name.")
        cfg = self._get(profile_id)
        eng = cfg["engine"]
        if eng == "duckdb":
            return self.execute_read(profile_id, f'DESCRIBE "{table_name}"', limit=200)
        if eng == "sqlite":
            return self.execute_read(profile_id, f"PRAGMA table_info('{table_name}')", limit=200)
        return self.execute_read(
            profile_id,
            f"SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = '{table_name}' ORDER BY ordinal_position",
            limit=200,
        )

    def execute_read(self, profile_id: str | None, sql: str, limit: int = 100) -> dict[str, Any]:
        cfg = self._get(profile_id)
        cleaned = validate_read_only_sql(sql)
        max_rows = max(1, min(int(limit or 100), 500))
        conn, eng_drv = self._connect(cfg, read_only=True)
        try:
            cur = conn.cursor() if eng_drv in {"sqlite", "psycopg", "psycopg2"} else conn.execute(cleaned)
            if eng_drv in {"sqlite", "psycopg", "psycopg2"}:
                cur.execute(cleaned)
            cols = [d[0] for d in cur.description] if cur.description else []
            raw_rows = cur.fetchmany(max_rows + 1)
            truncated = len(raw_rows) > max_rows
            rows = [
                {c: _json_safe(v) for c, v in zip(cols, r)}
                for r in raw_rows[:max_rows]
            ]
            return {
                "profile_id": cfg["profile_id"],
                "engine": cfg["engine"],
                "columns": cols,
                "rows": rows,
                "row_count": len(rows),
                "truncated": truncated,
            }
        except Exception as exc:
            raise RuntimeError(mask_sql_uri(str(exc))) from exc
        finally:
            conn.close()

    def query_data_file(self, file_path: str, sql: str, limit: int = 100) -> dict[str, Any]:
        """Run read-only DuckDB SQL directly against a CSV, TSV, Parquet, or Excel file."""
        target = Path(str(file_path or "")).resolve()
        if not any(target == root or root in target.parents for root in ALLOWED_FILE_ROOTS):
            raise ValueError("File path is outside allowed workspace directories.")
        if not target.exists() or not target.is_file():
            raise ValueError(f"Data file not found: {target.name}")
        ext = target.suffix.lower()
        if ext not in {".csv", ".tsv", ".parquet", ".xlsx", ".xls"}:
            raise ValueError(f"Unsupported data file extension: {ext}")

        cleaned = validate_read_only_sql(sql)
        max_rows = max(1, min(int(limit or 100), 500))
        conn = duckdb.connect(":memory:")
        try:
            escaped_path = target.as_posix().replace("'", "''")
            if ext in {".xlsx", ".xls"}:
                import pandas as pd

                df = pd.read_excel(target)
                conn.register("data", df)
            elif ext == ".tsv":
                conn.execute(f"CREATE TEMP VIEW data AS SELECT * FROM read_csv_auto('{escaped_path}', delim='\\t')")
            elif ext == ".parquet":
                conn.execute(f"CREATE TEMP VIEW data AS SELECT * FROM read_parquet('{escaped_path}')")
            else:
                conn.execute(f"CREATE TEMP VIEW data AS SELECT * FROM read_csv_auto('{escaped_path}')")
            try:
                conn.execute("SET enable_external_access = false")
            except Exception:
                pass

            cur = conn.execute(cleaned)
            cols = [d[0] for d in cur.description] if cur.description else []
            raw_rows = cur.fetchmany(max_rows + 1)
            rows = [{c: _json_safe(v) for c, v in zip(cols, r)} for r in raw_rows[:max_rows]]
            return {
                "profile_id": "duckdb",
                "engine": "duckdb",
                "file": target.name,
                "columns": cols,
                "rows": rows,
                "row_count": len(rows),
                "truncated": len(raw_rows) > max_rows,
            }
        finally:
            conn.close()

    def capture_before_snapshot(self, profile_id: str | None, sql: str) -> tuple[list[dict], bool, str] | None:
        """Best-effort rollback snapshot before UPDATE, DELETE, DROP, or TRUNCATE."""
        op, table_name = classify_write_sql(sql)
        if op not in {"sql_delete", "sql_delete_all", "sql_update", "sql_update_all", "sql_drop", "sql_truncate"}:
            return None
        if not table_name or table_name == "unknown" or not _SAFE_TABLE_RE.match(table_name):
            return None
        try:
            clean_sql = _strip_sql_comments(sql).rstrip(";")
            if op in {"sql_delete", "sql_update"}:
                # Strip trailing RETURNING clause and split outside single-quoted literals
                where_match = re.search(r"\bWHERE\b\s+(.+)$", clean_sql, re.IGNORECASE | re.DOTALL)
                if where_match:
                    where_clause = re.split(r"\bRETURNING\b", where_match.group(1), maxsplit=1, flags=re.IGNORECASE)[0].strip()
                    snap_sql = f"SELECT * FROM {table_name} WHERE {where_clause}"
                else:
                    snap_sql = f"SELECT * FROM {table_name}"
            else:
                snap_sql = f"SELECT * FROM {table_name}"
            res = self.execute_read(profile_id, snap_sql, limit=min(500, ROLLBACK_MAX_ROWS))
            return res["rows"], bool(res["truncated"]), table_name
        except Exception:
            return None

    def execute_write(self, profile_id: str | None, sql: str) -> dict[str, Any]:
        cfg = self._get(profile_id)
        cleaned = _validate_single_sql(sql)
        op, table_name = classify_write_sql(cleaned)
        conn, eng_drv = self._connect(cfg, read_only=False)
        try:
            if eng_drv == "duckdb":
                cur = conn.execute(cleaned)
                affected = getattr(cur, "rowcount", -1)
            else:
                cur = conn.cursor()
                cur.execute(cleaned)
                affected = cur.rowcount
                conn.commit()
            return {
                "ok": True,
                "profile_id": cfg["profile_id"],
                "engine": cfg["engine"],
                "operation": op,
                "table": table_name,
                "affected_rows": affected,
            }
        except Exception as exc:
            if hasattr(conn, "rollback"):
                try:
                    conn.rollback()
                except Exception:
                    pass
            raise RuntimeError(mask_sql_uri(str(exc))) from exc
        finally:
            conn.close()

    def restore_rows(self, profile_id: str | None, table_name: str, before_docs: list[dict[str, Any]]) -> dict[str, Any]:
        """Best-effort restore of snapshot rows (INSERT OR REPLACE for SQLite / INSERT for DuckDB/Postgres)."""
        if not before_docs or not _SAFE_TABLE_RE.match(table_name):
            return {"restored": 0, "note": "No snapshot rows to restore."}
        cfg = self._get(profile_id)
        conn, eng_drv = self._connect(cfg, read_only=False)
        try:
            cols = list(before_docs[0].keys())
            q = '"'
            col_list = ", ".join(f"{q}{c.replace(q, q + q)}{q}" for c in cols)
            tbl_q = ".".join(f"{q}{part.replace(q, q + q)}{q}" for part in table_name.split("."))
            placeholder = "%s" if eng_drv in {"psycopg", "psycopg2"} else "?"
            ph_list = ", ".join(placeholder for _ in cols)
            if eng_drv == "sqlite":
                stmt = f"INSERT OR REPLACE INTO {tbl_q} ({col_list}) VALUES ({ph_list})"
            elif eng_drv == "duckdb":
                stmt = f"INSERT OR REPLACE INTO {tbl_q} ({col_list}) VALUES ({ph_list})"
            else:
                stmt = f"INSERT INTO {tbl_q} ({col_list}) VALUES ({ph_list}) ON CONFLICT DO NOTHING"
            cur = conn.cursor() if eng_drv != "duckdb" else conn
            restored = 0
            for row in before_docs:
                cur.execute(stmt, [row.get(c) for c in cols])
                restored += 1
            if hasattr(conn, "commit"):
                conn.commit()
            return {"restored": restored, "table": table_name}
        finally:
            conn.close()


sql_manager = SqlConnectionManager()
