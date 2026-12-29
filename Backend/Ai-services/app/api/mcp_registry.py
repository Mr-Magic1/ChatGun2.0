"""Internal dynamic MCP Server Registry management endpoints."""
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.mcp_client import mcp_manager

router = APIRouter(prefix="/mcp/servers")
_BLOCKED_METADATA_HOSTS = frozenset({"169.254.169.254", "metadata.google.internal", "metadata.goog", "100.100.100.200"})


class RegisterServerRequest(BaseModel):
    server_id: str = Field(min_length=2, max_length=120)
    transport: str = "stdio"
    command: str = ""
    args: list[str] = Field(default_factory=list)
    url: str = ""
    env: dict[str, str] = Field(default_factory=dict)
    headers: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True


@router.post("/register")
async def register_server(body: RegisterServerRequest):
    transport = (body.transport or "stdio").strip().lower()
    if transport not in {"stdio", "streamable_http"}:
        raise HTTPException(400, f"Unsupported transport '{transport}'. Use 'stdio' or 'streamable_http'.")
    if transport == "streamable_http":
        parsed = urlparse((body.url or "").strip())
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise HTTPException(400, "streamable_http server requires a valid http(s) URL.")
        if parsed.hostname.lower() in _BLOCKED_METADATA_HOSTS:
            raise HTTPException(400, "Blocked metadata host URL.")
    elif not (body.command or "").strip():
        raise HTTPException(400, "stdio server requires a non-empty command.")
    try:
        st = await mcp_manager.register_server(
            body.server_id,
            {
                "transport": transport,
                "command": body.command.strip(),
                "args": body.args,
                "url": body.url.strip(),
                "env": body.env,
                "headers": body.headers,
            },
        )
        return {"success": True, "status": st}
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.delete("/{server_id}")
async def remove_server(server_id: str):
    try:
        await mcp_manager.remove_server(server_id)
        return {"success": True, "server_id": server_id}
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post("/{server_id}/ping")
async def ping_server(server_id: str):
    try:
        return await mcp_manager.ping_server(server_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/{server_id}/restart")
async def restart_server(server_id: str):
    try:
        return await mcp_manager.restart_server(server_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc))
    except Exception as exc:
        raise HTTPException(502, f"Restart failed: {exc}")


@router.get("/{server_id}/tools")
async def server_tools(server_id: str):
    try:
        tools = await mcp_manager.list_tools(server=server_id)
        return {"server_id": server_id, "count": len(tools), "tools": tools}
    except ValueError as exc:
        raise HTTPException(404, str(exc))
    except Exception as exc:
        raise HTTPException(502, f"Could not list tools: {exc}")


@router.get("/{server_id}/status")
async def server_status(server_id: str):
    statuses = mcp_manager.status()
    if server_id not in statuses:
        raise HTTPException(404, f"Unknown MCP server: {server_id}")
    return statuses[server_id]
