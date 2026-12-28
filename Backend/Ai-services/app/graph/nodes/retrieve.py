import asyncio

from app.graph.state import ChatState
from app.logging_utils import get_logger
from app.rag import retriever

logger = get_logger("node.retrieve")


async def retrieve(state: ChatState) -> dict:
    context, sources, trace = await asyncio.to_thread(
        retriever.retrieve_with_trace,
        state["user_id"],
        state["files"],
        state["query"],
        state["file_mode"],
    )
    logger.info("Hybrid RAG retrieved", extra=trace)
    return {"context": context, "sources": sources}
