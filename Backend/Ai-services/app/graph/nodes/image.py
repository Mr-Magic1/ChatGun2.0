from langchain_core.messages import AIMessage

from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState
from app.llm import get_llm
from app.mcp_client import call_tool


async def image(state: ChatState) -> dict:
    try:
        prompt = str((await get_llm().ainvoke(build_messages(state, prompts.IMAGE))).text).strip()
        artifact = await call_tool(
            "create_image", {"prompt": prompt, "title": state["query"][:80]}
        )
    except Exception as error:
        print("Image failed:", error)
        return {"messages": [AIMessage("I couldn't generate that image. Please try again.")]}

    # The prompt is kept in the reply so "make it blue" has something to edit
    return {"messages": [AIMessage(f"Here is your image.\n\nPrompt: {prompt}")], "artifact": artifact}
