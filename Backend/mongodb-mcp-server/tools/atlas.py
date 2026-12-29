"""Optional MongoDB Atlas Admin API v2 helpers (read-only + HITL write specs/executor).

Uses HTTP Digest authentication with Atlas Programmatic API keys:
- Env vars: ATLAS_PUBLIC_KEY, ATLAS_PRIVATE_KEY, ATLAS_PROJECT_ID
- Or Vault keys pushed by the server internally into `configure_atlas_credentials(...)`
  (never exposed to the LLM).
"""
import ipaddress
import os
import re
from typing import Any
from urllib.parse import quote

import requests
from requests.auth import HTTPDigestAuth

ATLAS_API_BASE = os.getenv("ATLAS_API_BASE", "https://cloud.mongodb.com/api/atlas/v2").rstrip("/")
ATLAS_ACCEPT = "application/vnd.atlas.2024-05-30+json"
ATLAS_TIMEOUT = 20

_runtime_creds: dict[str, str] = {}
_PROJECT_ID_RE = re.compile(r"^[a-fA-F0-9]{24}$")
_CLUSTER_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_PROCESS_ID_RE = re.compile(r"^[A-Za-z0-9.\-]+:\d{1,5}$")


def _validate_cidr_or_ip(entry: str) -> str:
    clean = (entry or "").strip()
    try:
        ipaddress.ip_network(clean, strict=False)
    except ValueError:
        raise ValueError("entry must be a valid IPv4/IPv6 address or CIDR block (e.g. '203.0.113.10/32').")
    return clean


def _validate_cluster_name(cluster_name: str) -> str:
    name = (cluster_name or "").strip()
    if not _CLUSTER_NAME_RE.match(name):
        raise ValueError("Invalid Atlas cluster_name.")
    return name


def _validate_process_id(process_id: str) -> str:
    pid = (process_id or "").strip()
    if not _PROCESS_ID_RE.match(pid):
        raise ValueError("process_id must match 'hostname:port'.")
    return pid


def configure_atlas_credentials(
    *,
    public_key: str,
    private_key: str,
    project_id: str,
) -> dict[str, Any]:
    """Internal server-only runtime credential injection from the encrypted Vault."""
    pub = (public_key or "").strip()
    priv = (private_key or "").strip()
    proj = (project_id or "").strip()
    if not pub or not priv or not proj:
        raise ValueError("public_key, private_key, and project_id are all required.")
    _runtime_creds["public_key"] = pub
    _runtime_creds["private_key"] = priv
    _runtime_creds["project_id"] = proj
    return {"configured": True, "project_id": proj, "public_key_hint": f"••••{pub[-4:]}" if len(pub) > 4 else "••••"}


def get_atlas_config(project_id: str | None = None) -> tuple[str, str, str] | None:
    pub = (_runtime_creds.get("public_key") or os.getenv("ATLAS_PUBLIC_KEY") or "").strip()
    priv = (_runtime_creds.get("private_key") or os.getenv("ATLAS_PRIVATE_KEY") or "").strip()
    proj = (project_id or _runtime_creds.get("project_id") or os.getenv("ATLAS_PROJECT_ID") or "").strip()
    if not pub or not priv or not proj:
        return None
    return pub, priv, proj


def _not_configured() -> dict[str, Any]:
    return {
        "configured": False,
        "message": (
            "MongoDB Atlas Admin API credentials are not configured. "
            "Store ATLAS_PUBLIC_KEY, ATLAS_PRIVATE_KEY, and ATLAS_PROJECT_ID in "
            "Backend/mongodb-mcp-server/.env or in the ChatGun Vault "
            "(atlas/public_key, atlas/private_key, atlas/project_id)."
        ),
    }


def _atlas_request(
    method: str,
    path: str,
    *,
    project_id: str | None = None,
    json_body: dict[str, Any] | list[Any] | None = None,
    params: dict[str, Any] | None = None,
) -> dict[str, Any] | list[Any]:
    cfg = get_atlas_config(project_id)
    if not cfg:
        return _not_configured()
    pub, priv, proj = cfg
    resolved_path = path.replace("{project_id}", proj)
    url = f"{ATLAS_API_BASE}{resolved_path}"
    resp = requests.request(
        method,
        url,
        auth=HTTPDigestAuth(pub, priv),
        headers={"Accept": ATLAS_ACCEPT, "Content-Type": "application/json"},
        json=json_body,
        params=params,
        timeout=ATLAS_TIMEOUT,
    )
    if resp.status_code >= 400:
        detail = ""
        try:
            err_json = resp.json()
            detail = err_json.get("detail") or err_json.get("reason") or err_json.get("errorCode") or ""
        except Exception:
            detail = resp.text[:300]
        # Never echo credentials back
        raise RuntimeError(f"Atlas API {method} {resolved_path} failed ({resp.status_code}): {detail}")
    if resp.status_code == 204 or not resp.content:
        return {"ok": True, "status_code": resp.status_code}
    return resp.json()


def _require_config(project_id: str | None = None) -> str:
    cfg = get_atlas_config(project_id)
    if not cfg:
        raise ValueError(
            "MongoDB Atlas Admin API credentials are not configured "
            "(need ATLAS_PUBLIC_KEY, ATLAS_PRIVATE_KEY, and ATLAS_PROJECT_ID)."
        )
    proj = cfg[2]
    if not _PROJECT_ID_RE.match(proj):
        raise ValueError("ATLAS_PROJECT_ID must be a 24-character hex MongoDB Atlas group/project ID.")
    return proj


# ============================================================
# READ-ONLY ATLAS TOOLS (AUTO)
# ============================================================

def list_clusters(project_id: str | None = None) -> dict[str, Any]:
    data = _atlas_request("GET", "/groups/{project_id}/clusters", project_id=project_id)
    if isinstance(data, dict) and data.get("configured") is False:
        return data
    results = data.get("results", []) if isinstance(data, dict) else []
    clusters = [
        {
            "name": c.get("name"),
            "state": c.get("stateName"),
            "mongo_version": c.get("mongoDBVersion"),
            "cluster_type": c.get("clusterType"),
            "paused": bool(c.get("paused")),
            "provider": (c.get("providerSettings") or {}).get("providerName"),
            "instance_size": (c.get("providerSettings") or {}).get("instanceSizeName"),
        }
        for c in results
    ]
    return {"configured": True, "count": len(clusters), "clusters": clusters}


def get_cluster_status(cluster_name: str, project_id: str | None = None) -> dict[str, Any]:
    name = _validate_cluster_name(cluster_name)
    data = _atlas_request("GET", f"/groups/{{project_id}}/clusters/{quote(name, safe='')}", project_id=project_id)
    if isinstance(data, dict) and data.get("configured") is False:
        return data
    return {
        "configured": True,
        "name": data.get("name"),
        "state": data.get("stateName"),
        "mongo_version": data.get("mongoDBVersion"),
        "cluster_type": data.get("clusterType"),
        "paused": bool(data.get("paused")),
        "backup_enabled": bool(data.get("backupEnabled")),
        "srv_address": (data.get("connectionStrings") or {}).get("standardSrv"),
        "replication_specs": len(data.get("replicationSpecs") or []),
    }


def list_alerts(status: str = "OPEN", project_id: str | None = None) -> dict[str, Any]:
    params = {"status": status.upper()} if status and status.lower() != "all" else None
    data = _atlas_request("GET", "/groups/{project_id}/alerts", project_id=project_id, params=params)
    if isinstance(data, dict) and data.get("configured") is False:
        return data
    results = data.get("results", []) if isinstance(data, dict) else []
    alerts = [
        {
            "id": a.get("id"),
            "event_type": a.get("eventTypeName"),
            "status": a.get("status"),
            "created": a.get("created"),
            "updated": a.get("updated"),
            "metric": (a.get("currentValue") or {}),
        }
        for a in results
    ]
    return {"configured": True, "count": len(alerts), "alerts": alerts}


def list_ip_access(project_id: str | None = None) -> dict[str, Any]:
    data = _atlas_request("GET", "/groups/{project_id}/accessList", project_id=project_id)
    if isinstance(data, dict) and data.get("configured") is False:
        return data
    results = data.get("results", []) if isinstance(data, dict) else []
    entries = [
        {
            "cidr_block": e.get("cidrBlock"),
            "ip_address": e.get("ipAddress"),
            "comment": e.get("comment"),
            "delete_after": e.get("deleteAfterDate"),
        }
        for e in results
    ]
    return {"configured": True, "count": len(entries), "entries": entries}


def list_db_users(project_id: str | None = None) -> dict[str, Any]:
    data = _atlas_request("GET", "/groups/{project_id}/databaseUsers", project_id=project_id)
    if isinstance(data, dict) and data.get("configured") is False:
        return data
    results = data.get("results", []) if isinstance(data, dict) else []
    users = [
        {
            "username": u.get("username"),
            "database_name": u.get("databaseName"),
            "roles": u.get("roles", []),
            "scopes": u.get("scopes", []),
        }
        for u in results
    ]
    return {"configured": True, "count": len(users), "users": users}


def performance_advisor(
    process_id: str,
    namespaces: str | None = None,
    project_id: str | None = None,
) -> dict[str, Any]:
    pid = _validate_process_id(process_id)
    params = {"namespaces": namespaces.strip()} if namespaces and namespaces.strip() else None
    data = _atlas_request(
        "GET",
        f"/groups/{{project_id}}/processes/{quote(pid, safe=':')}/performanceAdvisor/suggestedIndexes",
        project_id=project_id,
        params=params,
    )
    if isinstance(data, dict) and data.get("configured") is False:
        return data
    return {
        "configured": True,
        "process_id": pid,
        "suggested_indexes": data.get("suggestedIndexes", []) if isinstance(data, dict) else [],
        "shapes": data.get("shapes", []) if isinstance(data, dict) else [],
    }


# ============================================================
# WRITE ATLAS SPECS & EXECUTOR (STRICT HITL)
# ============================================================

def build_add_ip_access_spec(
    entry: str,
    comment: str = "",
    project_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    proj = _require_config(project_id)
    clean = _validate_cidr_or_ip(entry)
    payload = {"project_id": proj, "entry": clean, "comment": (comment or "").strip()[:120]}
    preview: dict[str, Any] = {"project_id": proj, "entry": clean, "comment": payload["comment"]}
    if clean == "0.0.0.0/0":
        preview["warning"] = "Opening 0.0.0.0/0 exposes your Atlas cluster to the ENTIRE internet!"
    return f"atlas:{proj}", "accessList", payload, preview


def build_remove_ip_access_spec(
    entry: str,
    project_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    proj = _require_config(project_id)
    clean = _validate_cidr_or_ip(entry)
    payload = {"project_id": proj, "entry": clean}
    preview = {
        "project_id": proj,
        "entry": clean,
        "warning": f"Removing '{clean}' may immediately block clients connecting from that IP.",
    }
    return f"atlas:{proj}", "accessList", payload, preview


def build_create_suggested_index_spec(
    cluster_name: str,
    database: str,
    collection: str,
    keys_json: str,
    project_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    import json

    proj = _require_config(project_id)
    cname = _validate_cluster_name(cluster_name)
    db_name = (database or "").strip()
    coll_name = (collection or "").strip()
    if not db_name or not coll_name:
        raise ValueError("cluster_name, database, and collection are required.")
    keys = json.loads(keys_json)
    if not isinstance(keys, dict) or not keys:
        raise ValueError("keys_json must be a non-empty JSON object (e.g. '{\"email\": 1}').")
    norm_keys = [{k: (-1 if int(v) < 0 else 1)} for k, v in keys.items()]
    payload = {
        "project_id": proj,
        "cluster_name": cname,
        "database": db_name,
        "collection": coll_name,
        "keys": norm_keys,
    }
    preview = {
        "project_id": proj,
        "cluster_name": cname,
        "namespace": f"{db_name}.{coll_name}",
        "keys": keys,
    }
    return f"atlas:{proj}", f"{cname}/{db_name}.{coll_name}", payload, preview


def build_pause_resume_spec(
    cluster_name: str,
    paused: bool,
    project_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    proj = _require_config(project_id)
    cname = _validate_cluster_name(cluster_name)
    action = "PAUSE" if paused else "RESUME"
    payload = {"project_id": proj, "cluster_name": cname, "paused": bool(paused)}
    preview = {
        "project_id": proj,
        "cluster_name": cname,
        "action": action,
        "warning": (
            f"Pausing cluster '{cname}' causes IMMEDIATE downtime for all connected apps!"
            if paused
            else f"Resuming cluster '{cname}' restarts billing and restores cluster availability."
        ),
    }
    return f"atlas:{proj}", f"clusters/{cname}", payload, preview


def execute_atlas_write(operation: str, payload: dict[str, Any]) -> dict[str, Any]:
    proj = payload["project_id"]
    if operation == "atlas_add_ip_access":
        entry = payload["entry"]
        body_item = {"cidrBlock": entry} if "/" in entry else {"ipAddress": entry}
        if payload.get("comment"):
            body_item["comment"] = payload["comment"]
        return _atlas_request("POST", "/groups/{project_id}/accessList", project_id=proj, json_body=[body_item])  # type: ignore[return-value]

    if operation == "atlas_remove_ip_access":
        from urllib.parse import quote

        encoded = quote(payload["entry"], safe="")
        return _atlas_request("DELETE", f"/groups/{{project_id}}/accessList/{encoded}", project_id=proj)  # type: ignore[return-value]

    if operation == "atlas_create_suggested_index":
        cname = _validate_cluster_name(payload["cluster_name"])
        body = {
            "db": payload["database"],
            "collection": payload["collection"],
            "keys": payload["keys"],
        }
        return _atlas_request(
            "POST",
            f"/groups/{{project_id}}/clusters/{quote(cname, safe='')}/index",
            project_id=proj,
            json_body=body,
        )  # type: ignore[return-value]

    if operation == "atlas_pause_resume_cluster":
        cname = _validate_cluster_name(payload["cluster_name"])
        return _atlas_request(
            "PATCH",
            f"/groups/{{project_id}}/clusters/{quote(cname, safe='')}",
            project_id=proj,
            json_body={"paused": bool(payload["paused"])},
        )  # type: ignore[return-value]

    raise ValueError(f"Unknown Atlas write operation: {operation}")
