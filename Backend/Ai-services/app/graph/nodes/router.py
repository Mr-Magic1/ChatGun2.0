from pydantic import BaseModel, Field

from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState, FileMode, Route
from app.llm import get_llm
from app.logging_utils import get_logger

logger = get_logger("node.router")


class RoutePlan(BaseModel):
    route: Route
    file_mode: FileMode = "none"
    query: str = Field(description="The latest request, rewritten to stand alone")


async def router(state: ChatState) -> dict:
    names = ", ".join(f["name"] for f in state.get("files", [])) or "none"
    # state still holds last turn's values, so clear them before building the prompt
    clean = {**state, "context": "", "file_mode": "none"}
    last = str(state["messages"][-1].text)
    try:
        plan = await get_llm().with_structured_output(RoutePlan).ainvoke(
            build_messages(clean, prompts.ROUTER.format(files=names))
        )
    except Exception:
        logger.exception("Router failed, falling back to chat")
        plan = RoutePlan(route="chat", query=last)

    return {
        "route": plan.route,
        "file_mode": plan.file_mode,
        "query": plan.query or last,
        "context": "",
        "sources": [],
        "artifact": None,
        "pending_approvals": [],
        "memory_updated": False,
    }
