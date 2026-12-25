"""Database node connected to Backend/mongodb-mcp-server over MCP stdio.

Read-only tools execute immediately (no HITL).
Write tools return `status: "approval_required"` from the MCP server because
this node never approves writes on its own; `execute_approved_write` is excluded
from the model's allowed tool list.
"""
import json
from datetime import timedelta
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage
from pydantic import BaseModel, Field

from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState
from app.llm import get_llm
from app.mcp_client import open_session, parse_tool_result

MAX_STEPS = 6
MAX_OBS_CHARS = 8000
BLOCKED_FOR_LLM = frozenset({"execute_approved_write"})


class DatabaseStep(BaseModel):
    thought: str = Field(default="", description="Brief reasoning for the next step")
    tool_name: str | None = Field(
        default=None,
        description="Name of the MongoDB MCP tool to call next, or null when ready to answer",
    )
    arguments_json: str = Field(
        default="{}",
        description="Valid JSON object string of arguments for tool_name",
    )
    final_answer: str = Field(
        default="",
        description="Clear Markdown answer for the user when tool_name is null",
    )


def _format_tools(tools: list[Any]) -> str:
    lines = []
    for t in tools:
        schema = t.inputSchema or {}
        props = schema.get("properties", {})
        required = set(schema.get("required", []))
        params = ", ".join(
            f"{k}{'' if k in required else '?'}: {v.get('type', 'any')}"
            for k, v in props.items()
        )
        lines.append(f"- `{t.name}({params})`: {t.description or ''}")
    return "\n".join(lines)


def _truncate_json(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False, indent=2)
    if len(text) <= MAX_OBS_CHARS:
        return text
    return text[:MAX_OBS_CHARS] + "\n... (truncated)"


async def database(state: ChatState) -> dict:
    pending_approvals: list[dict] = []
    try:
        async with open_session("mongodb") as session:
            listed = await session.list_tools()
            allowed_tools = [t for t in listed.tools if t.name not in BLOCKED_FOR_LLM]
            allowed_names = {t.name for t in allowed_tools}
            tool_docs = _format_tools(allowed_tools)

            convo = build_messages(state, prompts.DATABASE.format(tools=tool_docs))
            planner = get_llm().with_structured_output(DatabaseStep)

            for _ in range(MAX_STEPS):
                step = await planner.ainvoke(convo)
                if not step.tool_name:
                    answer = (step.final_answer or "").strip() or "Done."
                    return {
                        "messages": [AIMessage(answer)],
                        "pending_approvals": pending_approvals,
                    }

                if step.tool_name not in allowed_names:
                    obs = {"error": f"Tool '{step.tool_name}' is not available to the assistant."}
                else:
                    try:
                        args = json.loads(step.arguments_json or "{}")
                        if not isinstance(args, dict):
                            raise ValueError("arguments_json must decode to a JSON object")
                        raw_res = await session.call_tool(
                            step.tool_name,
                            args,
                            read_timeout_seconds=timedelta(seconds=60),
                        )
                        obs = parse_tool_result(raw_res)
                    except Exception as exc:
                        obs = {"error": str(exc)}

                if isinstance(obs, dict) and obs.get("status") == "approval_required":
                    pending_approvals.append(obs)

                convo.append(
                    AIMessage(
                        f"Calling `{step.tool_name}` with `{step.arguments_json}`"
                    )
                )
                convo.append(
                    HumanMessage(
                        f"Tool result for `{step.tool_name}`:\n```json\n{_truncate_json(obs)}\n```\n"
                        "Continue with another tool call if needed, or leave tool_name null and provide final_answer."
                    )
                )

            if pending_approvals:
                first = pending_approvals[0]
                msg = (
                    f"Human-in-the-loop approval is required before modifying "
                    f"`{first['database']}.{first['collection']}` "
                    f"(risk: **{first['risk']}**, approval ID: `{first['approval_id']}`). "
                    "No changes were made yet — review the preview below to approve or reject."
                )
            else:
                msg = "Reached the maximum database inspection steps. Please narrow your query."
            return {
                "messages": [AIMessage(msg)],
                "pending_approvals": pending_approvals,
            }
    except Exception as error:
        print("Database MCP failed:", error)
        return {
            "messages": [AIMessage(f"Could not access local MongoDB via MCP: {error}")],
            "pending_approvals": pending_approvals,
        }
