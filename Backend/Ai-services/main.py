from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import Depends, FastAPI, Request
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from app.api import chat, mcp_registry, memory, mongodb, rag
from app.api.deps import require_internal_key
from app.config import CHECKPOINT_DB
from app.graph.builder import build_graph
from app.logging_utils import configure_logging, get_logger, reset_log_context, set_log_context
from app.mcp_client import mcp_manager
from app.rag import store as rag_store

configure_logging()
logger = get_logger("main")


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with AsyncSqliteSaver.from_conn_string(str(CHECKPOINT_DB)) as checkpointer:
        await checkpointer.setup()
        app.state.graph = build_graph(checkpointer)
        await mcp_manager.start()
        logger.info("AI service initialized")
        try:
            yield
        finally:
            await mcp_manager.shutdown()


app = FastAPI(
    title="ChatGun AI Service",
    lifespan=lifespan,
    dependencies=[Depends(require_internal_key)],
)


@app.middleware("http")
async def correlation_id_middleware(request: Request, call_next):
    req_id = request.headers.get("x-request-id") or uuid4().hex[:12]
    tokens = set_log_context(request_id=req_id)
    try:
        response = await call_next(request)
        response.headers["x-request-id"] = req_id
        return response
    finally:
        reset_log_context(tokens)


app.include_router(chat.router)
app.include_router(memory.router)
app.include_router(rag.router)
app.include_router(mongodb.router)
app.include_router(mcp_registry.router)


@app.get("/")
async def health():
    return {"status": "ok"}


@app.get("/health")
async def detailed_health():
    try:
        chroma = await rag_store.health_async()
    except Exception as exc:
        chroma = {"status": "error", "error": str(exc)}
    return {
        "status": "ok" if chroma.get("status") == "ok" else "degraded",
        "chroma": chroma,
        "mcp_pool": mcp_manager.status(),
    }


@app.get("/mcp/status")
async def mcp_status():
    return {"servers": mcp_manager.status()}


@app.post("/mcp/refresh")
async def mcp_refresh(server: str | None = None):
    return await mcp_manager.refresh_tools(server=server)
