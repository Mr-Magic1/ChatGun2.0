from pydantic import BaseModel, Field

from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState, FileMode, Route
from app.llm import get_llm
from app.logging_utils import get_logger
from app.memory import commands

logger = get_logger("node.router")


class RoutePlan(BaseModel):
    route: Route
    file_mode: FileMode = "none"
    query: str = Field(description="The latest request, rewritten to stand alone")


async def router(state: ChatState) -> dict:
    # Fast resume path for a HITL-paused multi-step plan
    if state.get("plan_resume") and state.get("plan"):
        return {
            "route": "plan",
            "file_mode": "none",
            "memory_action": None,
            "memory_updated": False,
        }

    names = ", ".join(f["name"] for f in state.get("files", [])) or "none"
    msgs = state.get("messages") or []
    last = str(msgs[-1].text) if msgs else ""

    # Fast deterministic path for explicit "Remember that..." / "Forget..." commands
    if commands.parse_memory_command(last):
        plan = RoutePlan(route="memory", file_mode="none", query=last)
    else:
        # state still holds last turn's values, so clear them before building the prompt
        clean = {**state, "context": "", "file_mode": "none", "memories_used": []}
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
        "data_blocks": [],
        "memory_action": None,
        "memory_updated": False,
        "plan": [],
        "current_step_index": 0,
        "scratchpad": [],
        "plan_paused": False,
        "plan_resume": False,
        "plan_budget_used": 0,
    }
