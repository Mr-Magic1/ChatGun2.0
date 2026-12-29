"""Persistent MCP Connection Pool (stdio + extensible Streamable HTTP).

Each server runs inside its own dedicated asyncio task so anyio cancel scopes
from `stdio_client` and `ClientSession` are always entered and exited in the
exact same task (preventing cross-task shutdown crashes).
"""
import asyncio
import os
import sys
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from app.logging_utils import get_logger

logger = get_logger("mcp_pool")

BACKEND_DIR = Path(__file__).resolve().parents[2]
SERVERS: dict[str, dict[str, Any]] = {
    "tools": {
        "transport": "stdio",
        "script": BACKEND_DIR / "mcp-server" / "server.py",
    },
    "mongodb": {
        "transport": "stdio",
        "script": BACKEND_DIR / "mongodb-mcp-server" / "server.py",
    },
    "sql": {
        "transport": "stdio",
        "script": BACKEND_DIR / "sql-mcp-server" / "server.py",
    },
    "github": {
        "transport": "stdio",
        "script": BACKEND_DIR / "github-mcp-server" / "server.py",
    },
    "workspace": {
        "transport": "stdio",
        "script": BACKEND_DIR / "workspace-mcp-server" / "server.py",
    },
    "browser": {
        "transport": "stdio",
        "script": BACKEND_DIR / "browser-mcp-server" / "server.py",
    },
    "web": {
        "transport": "stdio",
        "script": BACKEND_DIR / "web-mcp-server" / "server.py",
    },
    "comms": {
        "transport": "stdio",
        "script": BACKEND_DIR / "comms-mcp-server" / "server.py",
    },
    "ltm": {
        "transport": "stdio",
        "script": BACKEND_DIR / "memory-mcp-server" / "server.py",
    },
}

DEFAULT_TOOLS_CACHE_TTL = float(os.getenv("MCP_TOOLS_CACHE_TTL_SECONDS", "300"))
DEFAULT_CALL_TIMEOUT = float(os.getenv("MCP_CALL_TIMEOUT_SECONDS", "120"))


def get_server_config(server: str = "tools") -> dict[str, Any]:
    if server not in SERVERS:
        raise ValueError(f"Unknown MCP server: {server}")
    return SERVERS[server]


def get_server_script(server: str = "tools") -> Path:
    cfg = get_server_config(server)
    if cfg.get("transport") != "stdio":
        raise ValueError(f"MCP server '{server}' is not a stdio server")
    return Path(cfg["script"])


def parse_tool_result(result: Any) -> dict:
    if result.isError:
        raise RuntimeError(" ".join(getattr(c, "text", "") for c in result.content))
    if result.structuredContent is not None:
        return result.structuredContent
    if result.content:
        text = getattr(result.content[0], "text", "")
        if text:
            import json

            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return {"text": text}
    return {}


def _serialize_tool(tool: Any) -> dict:
    return {
        "name": tool.name,
        "description": tool.description or "",
        "input_schema": tool.inputSchema or {},
    }


@dataclass
class _RpcRequest:
    kind: str  # "call_tool" | "list_tools" | "ping" | "stop"
    future: asyncio.Future
    name: str = ""
    arguments: dict | None = None
    timeout: float = DEFAULT_CALL_TIMEOUT
    force_refresh: bool = False


class _ServerWorker:
    """Dedicated single-task owner of one persistent MCP session."""

    def __init__(self, server_name: str, config: dict[str, Any]):
        self.server_name = server_name
        self.config = config
        self._queue: asyncio.Queue[_RpcRequest] = asyncio.Queue()
        self._task: asyncio.Task | None = None
        self._connected = False
        self._reconnects = 0
        self._last_error: str | None = None
        self._tools_cache: list[dict] | None = None
        self._tools_cached_at: float = 0.0
        self._last_ping_ok_at: float | None = None
        self._last_ping_latency_ms: float | None = None
        self._started_once = False

    def is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    def ensure_started(self) -> None:
        if not self.is_running():
            self._task = asyncio.create_task(self._run(), name=f"mcp-worker-{self.server_name}")

    async def request(
        self,
        kind: str,
        *,
        name: str = "",
        arguments: dict | None = None,
        timeout: float = DEFAULT_CALL_TIMEOUT,
        force_refresh: bool = False,
    ) -> Any:
        self.ensure_started()
        loop = asyncio.get_running_loop()
        fut = loop.create_future()
        await self._queue.put(
            _RpcRequest(
                kind=kind,
                future=fut,
                name=name,
                arguments=arguments,
                timeout=timeout,
                force_refresh=force_refresh,
            )
        )
        return await asyncio.wait_for(fut, timeout=timeout + 15)

    async def stop(self) -> None:
        if not self.is_running():
            self._fail_queued(RuntimeError(f"MCP server '{self.server_name}' stopped"))
            return
        loop = asyncio.get_running_loop()
        fut = loop.create_future()
        await self._queue.put(_RpcRequest(kind="stop", future=fut))
        try:
            await asyncio.wait_for(self._task, timeout=10)
        except Exception:
            self._task.cancel()
            try:
                await self._task
            except Exception:
                pass
        self._fail_queued(RuntimeError(f"MCP server '{self.server_name}' stopped"))
        self._connected = False

    def _fail_queued(self, exc: Exception) -> None:
        while not self._queue.empty():
            try:
                item = self._queue.get_nowait()
                if not item.future.done():
                    if item.kind == "stop":
                        item.future.set_result(True)
                    else:
                        item.future.set_exception(exc)
            except asyncio.QueueEmpty:
                break

    def status(self) -> dict[str, Any]:
        cache_age = (
            round(time.monotonic() - self._tools_cached_at, 1)
            if self._tools_cache is not None
            else None
        )
        return {
            "server": self.server_name,
            "transport": self.config.get("transport", "stdio"),
            "connected": self._connected,
            "worker_running": self.is_running(),
            "tool_count": len(self._tools_cache) if self._tools_cache is not None else None,
            "tools_cache_age_s": cache_age,
            "latency_ms": self._last_ping_latency_ms,
            "reconnects": self._reconnects,
            "last_error": self._last_error,
        }

    async def _open_transport(self):
        """Yield (read, write) for stdio or Streamable HTTP."""
        transport = self.config.get("transport", "stdio")
        if transport == "streamable_http":
            from mcp.client.streamable_http import streamablehttp_client

            url = str(self.config.get("url") or "").strip()
            if not url:
                raise ValueError(f"Missing URL for streamable_http server '{self.server_name}'")
            headers = dict(self.config.get("headers") or {}) or None
            return streamablehttp_client(url, headers=headers)

        if self.config.get("script"):
            cmd = sys.executable
            args = [str(self.config["script"])]
        else:
            cmd = str(self.config.get("command") or "").strip()
            args = [str(a) for a in (self.config.get("args") or [])]
            if not cmd:
                raise ValueError(f"Missing command/script for stdio server '{self.server_name}'")
        env_extra = dict(self.config.get("env") or {})
        merged_env = {**os.environ, **env_extra} if env_extra else None
        params = StdioServerParameters(command=cmd, args=args, env=merged_env)
        return stdio_client(params)

    async def _run(self) -> None:
        pending_req: _RpcRequest | None = None
        while True:
            try:
                transport_cm = await self._open_transport()
                async with transport_cm as streams:
                    read, write = streams[0], streams[1]
                    async with ClientSession(read, write) as session:
                        await session.initialize()
                        self._connected = True
                        self._last_error = None
                        if self._started_once:
                            self._reconnects += 1
                        self._started_once = True
                        logger.info(
                            "MCP server connected",
                            extra={"mcp_server": self.server_name, "reconnects": self._reconnects},
                        )

                        # Warm tool cache on connect
                        try:
                            listed = await session.list_tools()
                            self._tools_cache = [_serialize_tool(t) for t in listed.tools]
                            self._tools_cached_at = time.monotonic()
                        except Exception as exc:
                            self._last_error = str(exc)
                            logger.warning(
                                "Failed to warm MCP tool cache",
                                extra={"mcp_server": self.server_name, "error": str(exc)},
                            )

                        while True:
                            req = pending_req if pending_req is not None else await self._queue.get()
                            pending_req = None

                            if req.kind == "stop":
                                if not req.future.done():
                                    req.future.set_result(True)
                                self._connected = False
                                return

                            try:
                                if req.kind == "list_tools":
                                    expired = (
                                        self._tools_cache is None
                                        or (time.monotonic() - self._tools_cached_at)
                                        > DEFAULT_TOOLS_CACHE_TTL
                                    )
                                    if req.force_refresh or expired:
                                        listed = await session.list_tools()
                                        self._tools_cache = [_serialize_tool(t) for t in listed.tools]
                                        self._tools_cached_at = time.monotonic()
                                    result = list(self._tools_cache or [])
                                elif req.kind == "call_tool":
                                    raw = await session.call_tool(
                                        req.name,
                                        req.arguments or {},
                                        read_timeout_seconds=timedelta(seconds=req.timeout),
                                    )
                                    result = parse_tool_result(raw)
                                elif req.kind == "ping":
                                    t0 = time.perf_counter()
                                    await session.send_ping()
                                    self._last_ping_latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)
                                    self._last_ping_ok_at = time.monotonic()
                                    result = {"ok": True, "latency_ms": self._last_ping_latency_ms}
                                else:
                                    raise ValueError(f"Unknown MCP RPC kind: {req.kind}")

                                if not req.future.done():
                                    req.future.set_result(result)
                            except Exception as exc:
                                err_name = type(exc).__name__
                                err_msg = str(exc).lower()
                                is_drop = (
                                    isinstance(exc, (BrokenPipeError, ConnectionError, EOFError, OSError))
                                    or err_name in {"ClosedResourceError", "BrokenResourceError", "EndOfStream"}
                                    or "connection closed" in err_msg
                                    or "closedresourceerror" in err_msg
                                )
                                if is_drop:
                                    self._connected = False
                                    self._last_error = str(exc)
                                    logger.warning(
                                        "MCP transport dropped; reconnecting",
                                        extra={"mcp_server": self.server_name, "error": str(exc)},
                                    )
                                    if req.kind in {"list_tools", "ping"}:
                                        pending_req = req
                                        break
                                    if not req.future.done():
                                        req.future.set_exception(exc)
                                    break
                                if not req.future.done():
                                    req.future.set_exception(exc)
            except asyncio.CancelledError:
                self._connected = False
                raise
            except Exception as exc:
                self._connected = False
                self._last_error = str(exc)
                logger.exception(
                    "MCP worker session error",
                    extra={"mcp_server": self.server_name},
                )
                if pending_req is not None and not pending_req.future.done():
                    pending_req.future.set_exception(exc)
                    pending_req = None
                # Wait for either a stop request or next incoming RPC before retrying
                try:
                    req = await asyncio.wait_for(self._queue.get(), timeout=2.0)
                    if req.kind == "stop":
                        if not req.future.done():
                            req.future.set_result(True)
                        return
                    pending_req = req
                except asyncio.TimeoutError:
                    continue


class McpManager:
    """Manages persistent pooled MCP sessions across FastAPI lifespan."""

    def __init__(self, servers: dict[str, dict[str, Any]] | None = None):
        self._servers = servers or SERVERS
        self._workers: dict[str, _ServerWorker] = {
            name: _ServerWorker(name, cfg) for name, cfg in self._servers.items()
        }

    def _worker(self, server: str) -> _ServerWorker:
        if server not in self._workers:
            raise ValueError(f"Unknown MCP server: {server}")
        return self._workers[server]

    async def start(self) -> None:
        for name, worker in self._workers.items():
            try:
                worker.ensure_started()
                await worker.request("list_tools", timeout=20)
            except Exception as exc:
                logger.warning(
                    "MCP server failed to warm during startup (will retry on demand)",
                    extra={"mcp_server": name, "error": str(exc)},
                )

    async def shutdown(self) -> None:
        await asyncio.gather(
            *(worker.stop() for worker in self._workers.values()),
            return_exceptions=True,
        )
        logger.info("MCP pool shut down")

    async def call_tool(
        self,
        name: str,
        arguments: dict,
        server: str = "tools",
        timeout: float = DEFAULT_CALL_TIMEOUT,
    ) -> dict:
        return await self._worker(server).request(
            "call_tool",
            name=name,
            arguments=arguments,
            timeout=timeout,
        )

    async def list_tools(self, server: str = "mongodb", force_refresh: bool = False) -> list[dict]:
        return await self._worker(server).request(
            "list_tools",
            timeout=30,
            force_refresh=force_refresh,
        )

    async def refresh_tools(self, server: str | None = None) -> dict[str, Any]:
        targets = [server] if server else list(self._workers.keys())
        refreshed = {}
        for name in targets:
            tools = await self.list_tools(server=name, force_refresh=True)
            refreshed[name] = len(tools)
        return {"refreshed": refreshed}

    def status(self) -> dict[str, Any]:
        return {name: worker.status() for name, worker in self._workers.items()}

    async def register_server(self, name: str, config: dict[str, Any]) -> dict[str, Any]:
        clean = str(name or "").strip().lower()
        if not clean:
            raise ValueError("server_id is required")
        builtins = {"tools", "mongodb", "sql", "github", "workspace", "browser", "web", "comms", "ltm"}
        if clean in self._workers and clean not in builtins:
            await self._workers[clean].stop()
        if clean in builtins:
            return self._workers[clean].status()
        self._servers[clean] = dict(config)
        worker = _ServerWorker(clean, self._servers[clean])
        self._workers[clean] = worker
        return worker.status()

    async def remove_server(self, name: str) -> None:
        clean = str(name or "").strip().lower()
        if clean in {"tools", "mongodb", "sql", "github", "workspace", "browser", "web", "comms", "ltm"}:
            raise ValueError("Cannot remove built-in MCP servers")
        worker = self._workers.pop(clean, None)
        self._servers.pop(clean, None)
        if worker:
            await worker.stop()

    async def ping_server(self, name: str) -> dict[str, Any]:
        worker = self._worker(name)
        t0 = time.perf_counter()
        try:
            res = await worker.request("ping", timeout=15)
            latency = res.get("latency_ms") if isinstance(res, dict) else round((time.perf_counter() - t0) * 1000.0, 1)
            return {**worker.status(), "connected": True, "latency_ms": latency, "last_error": None}
        except Exception as exc:
            # Some stdio servers omit ping; fall back to list_tools health probe
            try:
                tools = await worker.request("list_tools", timeout=20, force_refresh=True)
                latency = round((time.perf_counter() - t0) * 1000.0, 1)
                worker._last_ping_latency_ms = latency
                return {**worker.status(), "connected": True, "latency_ms": latency, "tool_count": len(tools), "last_error": None}
            except Exception as inner:
                return {**worker.status(), "connected": False, "latency_ms": None, "last_error": str(inner or exc)}

    async def restart_server(self, name: str) -> dict[str, Any]:
        worker = self._worker(name)
        await worker.stop()
        worker._queue = asyncio.Queue()
        worker.ensure_started()
        t0 = time.perf_counter()
        tools = await worker.request("list_tools", timeout=25, force_refresh=True)
        latency = round((time.perf_counter() - t0) * 1000.0, 1)
        worker._last_ping_latency_ms = latency
        return {**worker.status(), "connected": True, "latency_ms": latency, "tool_count": len(tools)}


mcp_manager = McpManager()


@asynccontextmanager
async def open_session(server: str = "tools"):
    """Fallback one-shot stdio session helper for standalone scripts/tools."""
    script = get_server_script(server)
    params = StdioServerParameters(command=sys.executable, args=[str(script)])
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            yield session


async def call_tool(
    name: str,
    arguments: dict,
    server: str = "tools",
    timeout: float = DEFAULT_CALL_TIMEOUT,
) -> dict:
    from app.utils.tracing import get_current_trace

    trace = get_current_trace()
    t0 = trace.now_ms() if trace else 0.0
    try:
        res = await mcp_manager.call_tool(name, arguments, server=server, timeout=timeout)
        if trace:
            trace.add_span(
                node=f"mcp:{server}:{name}",
                offset_ms=t0,
                duration_ms=trace.now_ms() - t0,
                tool_io={"args": arguments, "keys": list(res.keys()) if isinstance(res, dict) else None},
                error=res.get("error") if isinstance(res, dict) and res.get("error") else None,
            )
        return res
    except Exception as exc:
        if trace:
            trace.add_span(
                node=f"mcp:{server}:{name}",
                offset_ms=t0,
                duration_ms=trace.now_ms() - t0,
                tool_io={"args": arguments},
                error=str(exc),
            )
        raise


async def list_tools(server: str = "mongodb", force_refresh: bool = False) -> list[dict]:
    return await mcp_manager.list_tools(server=server, force_refresh=force_refresh)
