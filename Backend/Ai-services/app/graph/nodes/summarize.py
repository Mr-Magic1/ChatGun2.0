from langchain_core.messages import HumanMessage, RemoveMessage, SystemMessage

from app.config import KEEP_MESSAGES
from app.graph import prompts
from app.graph.state import ChatState
from app.llm import get_llm
from app.logging_utils import get_logger

logger = get_logger("node.summarize")


async def summarize(state: ChatState) -> dict:
    if state.get("incognito"):
        return {}
    messages = state["messages"]
    cut = max(0, len(messages) - KEEP_MESSAGES)
    while cut < len(messages) and messages[cut].type != "human":
        cut += 1  # the kept window starts with a user message
    if cut >= len(messages):
        cut = max(0, len(messages) - KEEP_MESSAGES)
    old = messages[:cut]
    if not old:
        return {}

    transcript = "\n".join(f"{m.type}: {str(m.text)}" for m in old)
    request = f"Current summary:\n{state.get('summary', '')}\n\nNew messages:\n{transcript}"
    try:
        reply = await get_llm().ainvoke(
            [SystemMessage(prompts.SUMMARIZE), HumanMessage(request)]
        )
    except Exception:
        logger.exception("Summary failed, keeping messages")
        return {}  # nothing is lost; retried next turn

    return {
        "summary": str(reply.text).strip(),
        "messages": [RemoveMessage(id=m.id) for m in old],
        "memory_updated": True,
    }
