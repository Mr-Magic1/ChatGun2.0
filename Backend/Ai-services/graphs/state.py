from langchain_core.messages import SystemMessage
from langgraph.graph import MessagesState

SUMMARY_THRESHOLD = 10
KEEP_RECENT_MESSAGES = 6


class ChatState(MessagesState):
    intent: str
    file_path: str | None
    file_type: str | None
    file_title: str | None
    rag_sources: list[dict] | None
    summary: str | None
    summarized_count: int | None
    summarized_now: bool | None


def get_unsummarized_messages(state: ChatState) -> list:
    summarized_count = state.get("summarized_count") or 0
    return state["messages"][summarized_count:]


def build_prompt_messages(
    state: ChatState,
    system_prompt: str,
    max_recent: int = SUMMARY_THRESHOLD,
) -> list:
    """Combine system prompt, running conversation summary (if any), and recent unsummarized messages."""
    summary = (state.get("summary") or "").strip()
    full_prompt = (
        f"{system_prompt}\n\n[Earlier Conversation Summary]\n{summary}"
        if summary
        else system_prompt
    )
    recent = get_unsummarized_messages(state)[-max_recent:]
    return [SystemMessage(content=full_prompt), *recent]
