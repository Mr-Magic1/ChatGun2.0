from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState
from app.llm import get_llm


async def chat(state: ChatState) -> dict:
    # LangGraph streams the tokens of ainvoke by itself (Python 3.11+)
    reply = await get_llm().ainvoke(build_messages(state, prompts.CHAT))
    return {"messages": [reply]}
