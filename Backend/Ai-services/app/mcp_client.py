"""The only place the AI service talks to MCP servers."""
import json
import sys
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

BACKEND_DIR = Path(__file__).resolve().parents[2]
SERVERS: dict[str, Path] = {
    "tools": BACKEND_DIR / "mcp-server" / "server.py",
    "mongodb": BACKEND_DIR / "mongodb-mcp-server" / "server.py",
}


def get_server_script(server: str = "tools") -> Path:
    if server not in SERVERS:
        raise ValueError(f"Unknown MCP server: {server}")
    return SERVERS[server]


def parse_tool_result(result: Any) -> dict:
    if result.isError:
        raise RuntimeError(" ".join(getattr(c, "text", "") for c in result.content))
    if result.structuredContent is not None:
        return result.structuredContent
    if result.content:
        text = getattr(result.content[0], "text", "")
        if text:
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return {"text": text}
    return {}


@asynccontextmanager
async def open_session(server: str = "tools"):
    script = get_server_script(server)
    params = StdioServerParameters(command=sys.executable, args=[str(script)])
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            yield session


async def call_tool(name: str, arguments: dict, server: str = "tools") -> dict:
    async with open_session(server) as session:
        result = await session.call_tool(
            name, arguments, read_timeout_seconds=timedelta(seconds=200)
        )
    return parse_tool_result(result)


async def list_tools(server: str = "mongodb") -> list[dict]:
    async with open_session(server) as session:
        res = await session.list_tools()
    return [
        {
            "name": t.name,
            "description": t.description or "",
            "input_schema": t.inputSchema,
        }
        for t in res.tools
    ]
