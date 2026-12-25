from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from app.api import chat, mongodb, rag
from app.api.deps import require_internal_key
from app.config import CHECKPOINT_DB
from app.graph.builder import build_graph


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with AsyncSqliteSaver.from_conn_string(str(CHECKPOINT_DB)) as checkpointer:
        await checkpointer.setup()
        app.state.graph = build_graph(checkpointer)
        yield


app = FastAPI(
    title="ChatGun AI Service",
    lifespan=lifespan,
    dependencies=[Depends(require_internal_key)],
)
app.include_router(chat.router)
app.include_router(rag.router)
app.include_router(mongodb.router)


@app.get("/")
async def health():
    return {"status": "ok"}
