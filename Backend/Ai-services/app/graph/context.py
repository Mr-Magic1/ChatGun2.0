from langchain_core.messages import SystemMessage

from app.graph import prompts
from app.graph.state import ChatState


def build_messages(state: ChatState, system_prompt: str) -> list:
    """System prompt + summary + retrieved PDF text + recent messages."""
    parts = [system_prompt]
    if state.get("summary"):
        parts.append(f"Summary of earlier conversation:\n{state['summary']}")
    if state.get("context"):
        parts.append(prompts.WITH_CONTEXT.format(context=state["context"]))
    elif state.get("file_mode", "none") != "none" and not state.get("files"):
        parts.append(prompts.NO_FILES)
    return [SystemMessage("\n\n".join(parts)), *state["messages"]]
