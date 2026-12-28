from typing import Literal

from langchain_core.messages import AIMessage
from pydantic import BaseModel

from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState
from app.llm import get_llm
from app.logging_utils import get_logger
from app.mcp_client import call_tool

logger = get_logger("node.document")


class DocumentPlan(BaseModel):
    format: Literal["pdf", "docx", "pptx"]
    title: str
    markdown: str


async def document(state: ChatState) -> dict:
    try:
        plan = await get_llm().with_structured_output(DocumentPlan).ainvoke(
            build_messages(state, prompts.DOCUMENT)
        )
        artifact = await call_tool("create_document", plan.model_dump())
    except Exception:
        logger.exception("Document generation failed")
        return {"messages": [AIMessage("I couldn't create that document. Please try again.")]}

    # Listing the sections lets follow-ups like "expand section 2" work
    sections = "\n".join(
        f"- {line[3:].strip()}" for line in plan.markdown.splitlines() if line.startswith("## ")
    )
    text = f"Your {plan.format.upper()} is ready: **{plan.title}**\n{sections}".strip()
    return {"messages": [AIMessage(text)], "artifact": artifact}
