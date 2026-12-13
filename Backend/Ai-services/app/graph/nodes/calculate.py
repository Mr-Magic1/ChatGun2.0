from langchain_core.messages import AIMessage
from pydantic import BaseModel

from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState
from app.llm import get_llm
from app.utils.safe_math import evaluate


class Calculation(BaseModel):
    expression: str | None = None
    explanation: str = ""


async def calculate(state: ChatState) -> dict:
    try:
        plan = await get_llm().with_structured_output(Calculation).ainvoke(
            build_messages(state, prompts.CALCULATE)
        )
        if plan.expression:
            text = f"`{plan.expression}` = **{evaluate(plan.expression)}**"
        else:
            text = plan.explanation or "I couldn't work that out."
    except Exception as error:
        text = f"I couldn't calculate that: {error}"
    return {"messages": [AIMessage(text)]}
