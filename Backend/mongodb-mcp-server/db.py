"""MongoDB connection, safe parsing, and BSON serialization helpers."""
import json
import os
from functools import lru_cache
from typing import Any
from urllib.parse import urlparse

from bson import json_util
from pymongo import MongoClient
from pymongo.database import Database

SYSTEM_DBS = frozenset({"admin", "config", "local"})
BLOCKED_AGG_STAGES = frozenset({"$out", "$merge"})
BLOCKED_AGG_OPERATORS = frozenset({"$function", "$accumulator", "$where"})


def _default_db_from_uri(uri: str) -> str:
    parsed = urlparse(uri)
    path = (parsed.path or "").lstrip("/")
    return path.split("/", 1)[0] or "ChatGun"


def get_mongo_uri() -> str:
    return os.getenv("MONGO_URI", "mongodb://localhost:27017/ChatGun").strip()


def get_default_db_name() -> str:
    explicit = os.getenv("MONGO_DEFAULT_DB", "").strip()
    return explicit or _default_db_from_uri(get_mongo_uri())


def allow_system_db_writes() -> bool:
    return os.getenv("ALLOW_SYSTEM_DB_WRITES", "false").strip().lower() in {"1", "true", "yes"}


@lru_cache(maxsize=1)
def get_client() -> MongoClient:
    return MongoClient(get_mongo_uri(), serverSelectionTimeoutMS=5000)


def resolve_db_name(database: str | None = None) -> str:
    name = (database or "").strip() or get_default_db_name()
    if not name:
        raise ValueError("Database name cannot be empty.")
    return name


def get_db(database: str | None = None) -> Database:
    return get_client()[resolve_db_name(database)]


def validate_collection_name(collection: str, *, for_write: bool = False) -> str:
    name = (collection or "").strip()
    if not name:
        raise ValueError("Collection name cannot be empty.")
    if "\x00" in name:
        raise ValueError("Collection name cannot contain null bytes.")
    if for_write and name.startswith("system."):
        raise ValueError(f"Modifying system collection '{name}' is not allowed.")
    return name


def assert_write_allowed(database: str | None, collection: str) -> tuple[str, str]:
    db_name = resolve_db_name(database)
    coll_name = validate_collection_name(collection, for_write=True)
    if db_name in SYSTEM_DBS and not allow_system_db_writes():
        raise ValueError(
            f"Write operations on system database '{db_name}' are blocked. "
            "Set ALLOW_SYSTEM_DB_WRITES=true only if you really intend this."
        )
    return db_name, coll_name


def parse_json_value(
    raw: str | dict | list | None,
    *,
    expected: type | tuple[type, ...],
    default: Any = None,
    label: str = "JSON value",
) -> Any:
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        if default is not None:
            return default
        raise ValueError(f"{label} is required.")
    value = json_util.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(value, expected):
        expected_names = (
            ", ".join(t.__name__ for t in expected)
            if isinstance(expected, tuple)
            else expected.__name__
        )
        raise ValueError(f"{label} must be of type {expected_names}.")
    return value


def _scan_pipeline_node(node: Any) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            if key in BLOCKED_AGG_OPERATORS:
                raise ValueError(f"Operator '{key}' is blocked in read-only aggregations.")
            if key == "$facet" and isinstance(value, dict):
                for sub_pipeline in value.values():
                    assert_read_only_pipeline(sub_pipeline)
            elif key == "$lookup" and isinstance(value, dict) and "pipeline" in value:
                assert_read_only_pipeline(value["pipeline"])
            elif key in {"$unionWith"} and isinstance(value, dict) and "pipeline" in value:
                assert_read_only_pipeline(value["pipeline"])
            else:
                _scan_pipeline_node(value)
    elif isinstance(node, list):
        for item in node:
            _scan_pipeline_node(item)


def assert_read_only_pipeline(pipeline: list[Any]) -> None:
    if not isinstance(pipeline, list):
        raise ValueError("Aggregation pipeline must be a JSON array of stage objects.")
    for idx, stage in enumerate(pipeline):
        if not isinstance(stage, dict) or len(stage) == 0:
            raise ValueError(f"Pipeline stage {idx} must be a non-empty object.")
        for stage_name in stage:
            if stage_name in BLOCKED_AGG_STAGES:
                raise ValueError(
                    f"Stage '{stage_name}' modifies data and is forbidden in aggregate_read_only. "
                    "Read-only aggregations cannot write to collections."
                )
        _scan_pipeline_node(stage)


def serialize_bson(value: Any) -> Any:
    """Convert BSON types (ObjectId, datetime, Decimal128, bytes) into JSON-safe values."""
    return json.loads(json_util.dumps(value))
