"""Optional Read-Only Memory / Knowledge Graph FastMCP Server for external MCP clients (e.g., IDE agents).

- Connects to ChatGun's internal `/ltm/*` API using `INTERNAL_API_KEY`.
- Strictly READ-ONLY permissions by default (`include_local_only=False` unless `MEMORY_MCP_ALLOW_LOCAL_ONLY=true`).
"""
import os
from pathlib import Path
from typing import Any

import requests
from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

load_dotenv(Path(__file__).with_name(".env"))
load_dotenv(Path(__file__).resolve().parents[1] / "Ai-services" / ".env")

mcp = FastMCP("chatgun-memory-graph")
READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)

AI_SERVICE_URL = (os.getenv("AI_SERVICE_URL") or "http://127.0.0.1:8000").rstrip("/")
INTERNAL_API_KEY = (os.getenv("INTERNAL_API_KEY") or "").strip()
DEFAULT_USER_ID = (os.getenv("MEMORY_MCP_DEFAULT_USER_ID") or "").strip()
ALLOW_LOCAL_ONLY = os.getenv("MEMORY_MCP_ALLOW_LOCAL_ONLY", "false").strip().lower() in ("1", "true", "yes")
TIMEOUT_S = 15


def _headers() -> dict[str, str]:
    return {"x-internal-key": INTERNAL_API_KEY} if INTERNAL_API_KEY else {}


def _resolve_user(user_id: str) -> str:
    uid = (user_id or DEFAULT_USER_ID).strip()
    if not uid:
        raise ValueError("user_id is required (or set MEMORY_MCP_DEFAULT_USER_ID).")
    return uid


@mcp.tool(annotations=READ_ONLY)
def ltm_status() -> dict[str, Any]:
    """Check ChatGun Long-Term Memory vector store health and read-only permission defaults."""
    try:
        resp = requests.get(f"{AI_SERVICE_URL}/ltm/health", headers=_headers(), timeout=TIMEOUT_S)
        ok = resp.status_code == 200
        info = resp.json() if ok else {"error": resp.text[:200]}
    except Exception as exc:
        ok = False
        info = {"error": str(exc)}
    return {
        "ok": ok,
        "permissions": "read_only",
        "include_local_only_allowed": ALLOW_LOCAL_ONLY,
        "health": info,
    }


@mcp.tool(annotations=READ_ONLY)
def ltm_search(query: str, user_id: str = "", scopes: list[str] | None = None, k: int = 8) -> dict[str, Any]:
    """Search ChatGun's Long-Term Memory store (read-only; excludes `local_only` by default)."""
    uid = _resolve_user(user_id)
    q = str(query or "").strip()
    if not q:
        raise ValueError("query is required.")
    payload = {
        "user_id": uid,
        "query": q,
        "scopes": scopes or ["global"],
        "include_local_only": ALLOW_LOCAL_ONLY,
        "k": max(1, min(int(k or 8), 25)),
    }
    resp = requests.post(f"{AI_SERVICE_URL}/ltm/search", headers=_headers(), json=payload, timeout=TIMEOUT_S)
    resp.raise_for_status()
    data = resp.json()
    return {
        "permissions": "read_only",
        "count": data.get("count", 0),
        "memories": data.get("memories") or [],
    }


@mcp.tool(annotations=READ_ONLY)
def ltm_graph_neighbors(entity: str, user_id: str = "", k: int = 12) -> dict[str, Any]:
    """Return a lightweight knowledge-graph view (nodes & edges by scope/type) around an entity (`read-only`)."""
    res = ltm_search(query=entity, user_id=user_id, scopes=["global"], k=max(1, min(int(k or 12), 25)))
    root_node = {"id": f"entity:{entity}", "kind": "query", "label": entity}
    nodes: list[dict[str, Any]] = [root_node]
    edges: list[dict[str, str]] = []
    seen_nodes = {root_node["id"]}
    for mem in res["memories"]:
        mid = f"mem:{mem.get('memory_id')}"
        scope_id = f"scope:{mem.get('scope') or 'global'}"
        type_id = f"type:{mem.get('type') or 'semantic'}"
        for nid, kind, label in [
            (mid, "memory", str(mem.get("content") or "")[:160]),
            (scope_id, "scope", str(mem.get("scope") or "global")),
            (type_id, "type", str(mem.get("type") or "semantic")),
        ]:
            if nid not in seen_nodes:
                seen_nodes.add(nid)
                nodes.append({"id": nid, "kind": kind, "label": label})
        edges.append({"source": root_node["id"], "target": mid, "relation": "matches"})
        edges.append({"source": mid, "target": scope_id, "relation": "in_scope"})
        edges.append({"source": mid, "target": type_id, "relation": "has_type"})
    return {"permissions": "read_only", "entity": entity, "nodes": nodes, "edges": edges}


if __name__ == "__main__":
    mcp.run(transport="stdio")
