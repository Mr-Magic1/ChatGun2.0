"""Extract structured, re-runnable tabular `data_blocks` from read-only DB / DuckDB results."""
from typing import Any

MAX_DATA_BLOCK_ROWS = 200
MAX_DATA_BLOCK_COLS = 30

READ_ONLY_DB_TOOLS = frozenset(
    {
        "find_documents",
        "aggregate_read_only",
        "count_documents",
        "distinct_values",
        "list_collections",
        "list_databases",
        "query_sql_read_only",
        "query_data_file",
        "list_sql_tables",
    }
)

_STRIPPED_ARGS = frozenset({"profile_id", "user_id", "thread_id", "correlation_id", "dry_run", "uri"})
_ROW_KEYS = ("documents", "results", "rows", "collections", "databases", "values")


def _cell_value(val: Any) -> Any:
    if val is None or isinstance(val, (str, int, float, bool)):
        return val
    return str(val) if not isinstance(val, (dict, list)) else __import__("json").dumps(val, ensure_ascii=False)[:400]


def _normalize_rows(raw_items: list[Any], fallback_col: str = "value") -> list[dict[str, Any]]:
    rows = []
    for item in raw_items[:MAX_DATA_BLOCK_ROWS]:
        if isinstance(item, dict):
            rows.append({str(k): _cell_value(v) for k, v in list(item.items())[:MAX_DATA_BLOCK_COLS]})
        else:
            rows.append({fallback_col: _cell_value(item)})
    return rows


def _infer_columns(rows: list[dict[str, Any]]) -> tuple[list[str], list[str]]:
    cols: list[str] = []
    seen: set[str] = set()
    for r in rows[:50]:
        for k in r.keys():
            if k not in seen and len(cols) < MAX_DATA_BLOCK_COLS:
                seen.add(k)
                cols.append(k)
    numeric_cols: list[str] = []
    for col in cols:
        sample = [r[col] for r in rows[:50] if r.get(col) is not None and r.get(col) != ""]
        if sample and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in sample):
            numeric_cols.append(col)
    return cols, numeric_cols


def extract_data_block(
    tool_name: str,
    args: dict[str, Any],
    obs: Any,
    *,
    profile_id: str = "local",
    source: str = "mongodb",
    block_id: str = "db_1",
) -> dict[str, Any] | None:
    """Return a compact typed data block if obs contains structured tabular data."""
    if source == "mongodb" and tool_name not in READ_ONLY_DB_TOOLS:
        return None
    if not isinstance(obs, dict) or obs.get("status") == "approval_required" or obs.get("error"):
        return None

    raw_list: list[Any] | None = None
    fallback_col = "value"
    for key in _ROW_KEYS:
        val = obs.get(key)
        if isinstance(val, list) and len(val) > 0:
            raw_list = val
            fallback_col = key[:-1] if key.endswith("s") else key
            break

    # Handle count_documents returning scalar { count: N } as a 1-row block? Skip trivial scalars so chat stays clean
    if raw_list is None:
        return None

    rows = _normalize_rows(raw_list, fallback_col=fallback_col)
    if not rows:
        return None
    columns, numeric_columns = _infer_columns(rows)
    if not columns:
        return None

    db = str(args.get("database") or obs.get("database") or "").strip()
    col = str(args.get("collection") or obs.get("collection") or "").strip()
    title = f"{db}.{col}" if db and col else (col or db or tool_name)
    safe_args = {k: v for k, v in (args or {}).items() if k not in _STRIPPED_ARGS}

    return {
        "id": block_id,
        "source": source,
        "title": title,
        "tool_name": tool_name,
        "profile_id": profile_id or "local",
        "database": db,
        "collection": col,
        "arguments": safe_args,
        "columns": columns,
        "numeric_columns": numeric_columns,
        "rows": rows,
        "total_rows": len(raw_list),
        "truncated": len(raw_list) > MAX_DATA_BLOCK_ROWS,
    }
