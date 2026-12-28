"""Explicit Long-Term Memory command node ('Remember that...' / 'Forget...').

Never deletes memories automatically — `forget` emits a query for the gateway
to list matching records (including `local_only` locally) for confirmation.
Secrets/URIs/keys are blocked before emitting any `remember` action.
"""
from typing import Literal

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from app.graph import prompts
from app.graph.state import ChatState
from app.llm import get_llm
from app.logging_utils import get_logger
from app.memory import commands, scrubber

logger = get_logger("node.memory_cmd")


class MemoryCommandPlan(BaseModel):
    action: Literal["remember", "forget", "none"]
    content: str = Field(default="", description="Standalone sentence to remember")
    type: Literal["semantic", "glossary", "episodic", "procedural"] = "semantic"
    scope: str = Field(default="global", description="global or db_profile:<id>")
    query: str = Field(default="", description="Search phrase for forget matches")


async def memory_cmd(state: ChatState) -> dict:
    last = str(state["messages"][-1].text).strip()
    profile_id = (state.get("db_profile_id") or "local").strip().lower() or "local"

    parsed = commands.parse_memory_command(last)
    if parsed and parsed["action"] == "remember":
        mem_type, scope = commands.infer_memory_metadata(parsed["content"], profile_id)
        plan = MemoryCommandPlan(
            action="remember",
            content=parsed["content"],
            type=mem_type,
            scope=scope,
        )
    elif parsed and parsed["action"] == "forget":
        plan = MemoryCommandPlan(action="forget", query=parsed["query"])
    else:
        try:
            plan = await get_llm().with_structured_output(MemoryCommandPlan).ainvoke(
                [
                    SystemMessage(prompts.MEMORY_COMMAND.format(db_profile_id=profile_id)),
                    HumanMessage(last),
                ]
            )
        except Exception:
            logger.exception("Memory command parser failed")
            plan = MemoryCommandPlan(action="none")

    if plan.action == "remember":
        content = plan.content.strip()
        if not content:
            return {
                "messages": [AIMessage("Tell me the exact preference or fact you'd like me to remember.")],
                "memory_action": None,
            }
        rule = scrubber.detect_secret(content)
        if rule:
            return {
                "messages": [
                    AIMessage(
                        f"I cannot save this to Long-Term Memory because it appears to contain a secret (`{rule}`). "
                        "Store credentials in **Settings -> Encrypted Secrets Vault** instead."
                    )
                ],
                "memory_action": None,
            }
        if state.get("incognito"):
            return {
                "messages": [
                    AIMessage(
                        "**Incognito (No-Memory) mode** is enabled for this chat, so I did not save that memory. "
                        "Disable Incognito to save Long-Term Memories."
                    )
                ],
                "memory_action": None,
            }
        scope = plan.scope.strip() or "global"
        if scope != "global" and not scope.startswith("db_profile:") and not scope.startswith("thread:"):
            scope = "global"
        action = {
            "action": "remember",
            "content": content[:2000],
            "type": plan.type,
            "scope": scope,
            "sensitivity": "standard",
            "pinned": True,
        }
        return {
            "messages": [
                AIMessage(
                    f"Saved pinned memory (**{plan.type}**, scope: `{scope}`):\n> {content[:2000]}"
                )
            ],
            "memory_action": action,
        }

    if plan.action == "forget":
        query = (plan.query or "").strip()
        if not query:
            return {
                "messages": [AIMessage("Tell me which memory topic you'd like me to find and forget.")],
                "memory_action": None,
            }
        return {
            "messages": [AIMessage(f"Searching saved memories matching **{query}** for confirmation...")],
            "memory_action": {"action": "forget", "query": query[:300]},
        }

    return {
        "messages": [
            AIMessage(
                "To update Long-Term Memory explicitly, say e.g. **\"Remember that I prefer INR currency.\"** "
                "or **\"Forget my currency preference.\"**"
            )
        ],
        "memory_action": None,
    }
