import asyncio

from app.graph.state import ChatState
from app.rag import retriever


async def retrieve(state: ChatState) -> dict:
    context, sources = await asyncio.to_thread(
        retriever.retrieve,
        state["user_id"],
        state["files"],
        state["query"],
        state["file_mode"],
    )
    return {"context": context, "sources": sources}
