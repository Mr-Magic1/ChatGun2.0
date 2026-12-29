"""Multi-profile MongoDB ConnectionManager (local + Atlas), masking, and BSON helpers."""
import json
import os
import re
import threading
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

from bson import json_util
from pymongo import MongoClient
from pymongo.database import Database

SYSTEM_DBS = frozenset({"admin", "config", "local"})
BLOCKED_AGG_STAGES = frozenset({"$out", "$merge"})
BLOCKED_AGG_OPERATORS = frozenset({"$function", "$accumulator", "$where"})
ALLOWED_POLICIES = frozenset({"hitl_writes", "read_only_locked", "strict_critical"})
ALLOWED_ENVS = frozenset({"local", "staging", "prod"})

_URI_CREDS_RE = re.compile(r"(mongodb(?:\+srv)?://)([^/@\s]+@)", re.IGNORECASE)


def mask_mongo_uri(value: str | None) -> str:
    """Scrub embedded username:password credentials from MongoDB URIs and error strings."""
    if not value:
        return ""
    return _URI_CREDS_RE.sub(r"\1****@", str(value))


def _default_db_from_uri(uri: str) -> str:
    parsed = urlparse(uri)
    path = (parsed.path or "").lstrip("/")
    return path.split("/", 1)[0] or "ChatGun"


def get_mongo_uri() -> str:
    return os.getenv("MONGO_URI", "mongodb://localhost:27017/ChatGun").strip()


def get_default_db_name(profile_id: str | None = None) -> str:
    if profile_id and profile_id.strip():
        return connection_manager.get_profile(profile_id).default_db
    explicit = os.getenv("MONGO_DEFAULT_DB", "").strip()
    return explicit or _default_db_from_uri(get_mongo_uri())


def allow_system_db_writes() -> bool:
    return os.getenv("ALLOW_SYSTEM_DB_WRITES", "false").strip().lower() in {"1", "true", "yes"}


def _idle_timeout_seconds() -> float:
    try:
        return max(30.0, float(os.getenv("MONGO_CLIENT_IDLE_SECONDS", "600")))
    except ValueError:
        return 600.0


@dataclass
class ProfileConfig:
    profile_id: str
    uri: str
    default_db: str
    label: str = ""
    env: str = "local"  # "local" | "staging" | "prod"
    policy: str = "hitl_writes"  # "hitl_writes" | "read_only_locked" | "strict_critical"
    allow_system_db_writes: bool = False
    max_query_limit: int = 200
    is_builtin: bool = False

    @property
    def mode(self) -> str:
        return "atlas" if self.uri.lower().startswith("mongodb+srv://") or "mongodb.net" in self.uri.lower() else "local"

    def to_public_dict(self, *, connected: bool = False) -> dict[str, Any]:
        return {
            "profile_id": self.profile_id,
            "label": self.label or self.profile_id,
            "env": self.env,
            "mode": self.mode,
            "masked_uri": mask_mongo_uri(self.uri),
            "default_db": self.default_db,
            "policy": self.policy,
            "allow_system_db_writes": self.allow_system_db_writes,
            "max_query_limit": self.max_query_limit,
            "is_builtin": self.is_builtin,
            "connected": connected,
        }


class ConnectionManager:
    """Manages named MongoClient instances for local MongoDB and MongoDB Atlas."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._profiles: dict[str, ProfileConfig] = {}
        self._clients: dict[str, tuple[MongoClient, float]] = {}
        self._loaded_env = False

    def _ensure_env_profiles(self) -> None:
        if self._loaded_env:
            return
        with self._lock:
            if self._loaded_env:
                return
            local_uri = get_mongo_uri()
            local_db = os.getenv("MONGO_DEFAULT_DB", "").strip() or _default_db_from_uri(local_uri)
            self._profiles["local"] = ProfileConfig(
                profile_id="local",
                uri=local_uri,
                default_db=local_db,
                label="Local MongoDB",
                env="local",
                policy="hitl_writes",
                allow_system_db_writes=allow_system_db_writes(),
                max_query_limit=200,
                is_builtin=True,
            )

            self._loaded_env = True
            raw_extra = os.getenv("MONGO_PROFILES_JSON", "").strip()
            if raw_extra:
                try:
                    parsed = json.loads(raw_extra)
                    if isinstance(parsed, dict):
                        items = list(parsed.values())
                    elif isinstance(parsed, list):
                        items = parsed
                    else:
                        items = []
                    for item in items:
                        if isinstance(item, dict) and item.get("profile_id") and item.get("uri"):
                            self.register_profile(
                                profile_id=str(item["profile_id"]),
                                uri=str(item["uri"]),
                                default_db=item.get("default_db"),
                                label=str(item.get("label") or ""),
                                env=str(item.get("env") or "staging"),
                                policy=str(item.get("policy") or "hitl_writes"),
                                allow_system_db_writes=bool(item.get("allow_system_db_writes", False)),
                                max_query_limit=int(item.get("max_query_limit", 100)),
                            )
                except Exception:
                    # Never crash local profile startup due to malformed extra profile JSON
                    pass

    def _evict_idle_locked(self) -> None:
        cutoff = time.monotonic() - _idle_timeout_seconds()
        stale = [pid for pid, (_, last_used) in self._clients.items() if last_used < cutoff]
        for pid in stale:
            client, _ = self._clients.pop(pid)
            try:
                client.close()
            except Exception:
                pass

    def _validate_uri(self, uri: str) -> str:
        clean = (uri or "").strip()
        if not re.match(r"^mongodb(\+srv)?://", clean, re.IGNORECASE):
            raise ValueError("MongoDB URI must start with 'mongodb://' or 'mongodb+srv://'.")
        return clean

    def register_profile(
        self,
        *,
        profile_id: str,
        uri: str,
        default_db: str | None = None,
        label: str = "",
        env: str = "staging",
        policy: str | None = None,
        allow_system_db_writes: bool = False,
        max_query_limit: int = 100,
    ) -> dict[str, Any]:
        self._ensure_env_profiles()
        pid = (profile_id or "").strip().lower()
        if not re.match(r"^[a-z0-9][a-z0-9_-]{0,47}$", pid):
            raise ValueError("profile_id must be 1-48 chars (lowercase letters, digits, '-' or '_').")
        if pid == "local":
            raise ValueError("Cannot overwrite the built-in 'local' profile dynamically.")

        clean_uri = self._validate_uri(uri)
        clean_env = env.strip().lower() if env else "staging"
        if clean_env not in ALLOWED_ENVS:
            clean_env = "staging"
        default_policy = "read_only_locked" if clean_env == "prod" else "hitl_writes"
        clean_policy = (policy or default_policy).strip().lower()
        if clean_policy not in ALLOWED_POLICIES:
            clean_policy = default_policy

        cfg = ProfileConfig(
            profile_id=pid,
            uri=clean_uri,
            default_db=(default_db or "").strip() or _default_db_from_uri(clean_uri),
            label=(label or pid).strip()[:80],
            env=clean_env,
            policy=clean_policy,
            allow_system_db_writes=bool(allow_system_db_writes),
            max_query_limit=max(1, min(500, int(max_query_limit or 100))),
            is_builtin=False,
        )

        with self._lock:
            old = self._clients.pop(pid, None)
            if old:
                try:
                    old[0].close()
                except Exception:
                    pass
            self._profiles[pid] = cfg
        return cfg.to_public_dict(connected=False)

    def remove_profile(self, profile_id: str) -> dict[str, Any]:
        self._ensure_env_profiles()
        pid = (profile_id or "").strip().lower()
        if pid == "local":
            raise ValueError("Cannot remove the built-in 'local' profile.")
        with self._lock:
            removed = self._profiles.pop(pid, None)
            old = self._clients.pop(pid, None)
            if old:
                try:
                    old[0].close()
                except Exception:
                    pass
        if not removed:
            raise ValueError(f"Profile '{pid}' not found.")
        return {"removed": True, "profile_id": pid}

    def resolve_profile_id(self, profile_id: str | None = None) -> str:
        self._ensure_env_profiles()
        pid = (profile_id or "local").strip().lower() or "local"
        if pid not in self._profiles:
            raise ValueError(f"Unknown MongoDB profile '{pid}'.")
        return pid

    def get_profile(self, profile_id: str | None = None) -> ProfileConfig:
        pid = self.resolve_profile_id(profile_id)
        return self._profiles[pid]

    def list_profiles(self) -> list[dict[str, Any]]:
        self._ensure_env_profiles()
        with self._lock:
            self._evict_idle_locked()
            return [
                cfg.to_public_dict(connected=pid in self._clients)
                for pid, cfg in self._profiles.items()
            ]

    def get_client(self, profile_id: str | None = None) -> MongoClient:
        pid = self.resolve_profile_id(profile_id)
        now = time.monotonic()
        with self._lock:
            self._evict_idle_locked()
            cached = self._clients.get(pid)
            if cached:
                client, _ = cached
                self._clients[pid] = (client, now)
                return client

            cfg = self._profiles[pid]
            kwargs: dict[str, Any] = {
                "serverSelectionTimeoutMS": 5000,
                "connectTimeoutMS": 5000,
                "socketTimeoutMS": 15000,
                "retryWrites": True,
                "appname": f"ChatGun-MCP-{pid}",
            }
            if cfg.uri.lower().startswith("mongodb+srv://"):
                kwargs["tls"] = True

            client = MongoClient(cfg.uri, **kwargs)
            self._clients[pid] = (client, now)
            return client

    def test_connection(self, profile_id: str | None = None) -> dict[str, Any]:
        cfg = self.get_profile(profile_id)
        started = time.perf_counter()
        try:
            client = self.get_client(cfg.profile_id)
            client.admin.command("ping")
            latency_ms = round((time.perf_counter() - started) * 1000, 1)
            server_version = None
            try:
                server_version = client.server_info().get("version")
            except Exception:
                pass
            return {
                "ok": True,
                "profile_id": cfg.profile_id,
                "label": cfg.label,
                "env": cfg.env,
                "mode": cfg.mode,
                "masked_uri": mask_mongo_uri(cfg.uri),
                "default_db": cfg.default_db,
                "policy": cfg.policy,
                "latency_ms": latency_ms,
                "server_version": server_version,
            }
        except Exception as exc:
            latency_ms = round((time.perf_counter() - started) * 1000, 1)
            return {
                "ok": False,
                "profile_id": cfg.profile_id,
                "label": cfg.label,
                "env": cfg.env,
                "mode": cfg.mode,
                "masked_uri": mask_mongo_uri(cfg.uri),
                "default_db": cfg.default_db,
                "policy": cfg.policy,
                "latency_ms": latency_ms,
                "error": mask_mongo_uri(str(exc)),
            }

    def close_all(self) -> None:
        with self._lock:
            for client, _ in self._clients.values():
                try:
                    client.close()
                except Exception:
                    pass
            self._clients.clear()


connection_manager = ConnectionManager()


def get_client(profile_id: str | None = None) -> MongoClient:
    return connection_manager.get_client(profile_id)


def get_max_query_limit(profile_id: str | None = None) -> int:
    return connection_manager.get_profile(profile_id).max_query_limit


def resolve_db_name(database: str | None = None, profile_id: str | None = None) -> str:
    name = (database or "").strip() or get_default_db_name(profile_id)
    if not name:
        raise ValueError("Database name cannot be empty.")
    return name


def get_db(database: str | None = None, profile_id: str | None = None) -> Database:
    return get_client(profile_id)[resolve_db_name(database, profile_id)]


def validate_collection_name(collection: str, *, for_write: bool = False) -> str:
    name = (collection or "").strip()
    if not name:
        raise ValueError("Collection name cannot be empty.")
    if "\x00" in name:
        raise ValueError("Collection name cannot contain null bytes.")
    if for_write and name.startswith("system."):
        raise ValueError(f"Modifying system collection '{name}' is not allowed.")
    return name


def assert_write_allowed(
    database: str | None,
    collection: str,
    profile_id: str | None = None,
) -> tuple[str, str]:
    cfg = connection_manager.get_profile(profile_id)
    if cfg.policy == "read_only_locked":
        raise ValueError(
            f"Profile '{cfg.profile_id}' ({cfg.env}) is read-only locked. "
            "Write operations are blocked on this connection."
        )
    db_name = resolve_db_name(database, cfg.profile_id)
    coll_name = validate_collection_name(collection, for_write=True)
    if db_name in SYSTEM_DBS and not cfg.allow_system_db_writes:
        raise ValueError(
            f"Write operations on system database '{db_name}' are blocked. "
            "Enable allow_system_db_writes only if you really intend this."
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
