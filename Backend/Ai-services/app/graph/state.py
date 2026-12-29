from typing import Annotated, Literal, TypedDict

from langgraph.channels import UntrackedValue
from langgraph.graph import MessagesState

Route = Literal["chat", "document", "image", "calculate", "database", "sql", "memory", "plan"]
FileMode = Literal["none", "search", "whole"]


class FileRef(TypedDict):
    id: str
    name: str


class Source(TypedDict):
    file_id: str
    name: str
    page: int | None


class Artifact(TypedDict):
    path: str
    title: str
    file_type: str
    mime_type: str


class ChatState(MessagesState):
    # memory: kept across turns (messages comes from MessagesState)
    summary: str

    # input: sent by the gateway on every turn
    user_id: str
    thread_id: str
    files: list[FileRef]          # PDFs attached to this chat
    db_profile_id: str
    db_profile_meta: dict         # sanitized metadata only (never contains URI)
    dry_run: bool
    incognito: bool
    allow_local_only_memories: bool

    # router output
    route: Route
    file_mode: FileMode
    query: str                    # request rewritten to stand on its own

    # turn output
    context: Annotated[str, UntrackedValue]   # retrieved text, never checkpointed
    sources: list[Source]
    artifact: Artifact | None
    pending_approvals: list[dict]
    data_blocks: list[dict]
    memories_used: list[dict]
    memory_action: dict | None
    memory_updated: bool

    # multi-step planner state (checkpointed for HITL mid-plan pause/resume)
    plan: list[dict]
    current_step_index: int
    scratchpad: list[dict]
    plan_paused: bool
    plan_resume: bool
    plan_budget_used: int
    approval_outcome: str
