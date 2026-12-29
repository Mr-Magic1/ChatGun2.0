from langgraph.graph import END, START, StateGraph

from app.config import MAX_MESSAGES
from app.graph.nodes.calculate import calculate
from app.graph.nodes.chat import chat
from app.graph.nodes.database import database
from app.graph.nodes.document import document
from app.graph.nodes.image import image
from app.graph.nodes.memory_cmd import memory_cmd
from app.graph.nodes.planner import planner, step_executor, synthesizer, verifier
from app.graph.nodes.retrieve import retrieve
from app.graph.nodes.router import router
from app.graph.nodes.sql_worker import sql_worker
from app.graph.nodes.summarize import summarize
from app.graph.state import ChatState

WORKERS = {
    "chat": chat,
    "document": document,
    "image": image,
    "calculate": calculate,
    "database": database,
    "sql": sql_worker,
    "memory": memory_cmd,
}


def after_router(state: ChatState) -> str:
    if state.get("plan_resume") and state.get("plan"):
        return "step_executor"
    if state["route"] == "plan":
        return "planner"
    if state["route"] not in ("chat", "document") or state["file_mode"] == "none":
        return state["route"]
    # without an attached file, the chat node asks the user for one
    return "retrieve" if state.get("files") else "chat"


def after_worker(state: ChatState) -> str:
    return "summarize" if len(state["messages"]) > MAX_MESSAGES else END


def build_graph(checkpointer):
    graph = StateGraph(ChatState)
    graph.add_node("router", router)
    graph.add_node("retrieve", retrieve)
    graph.add_node("summarize", summarize)
    graph.add_node("planner", planner)
    graph.add_node("step_executor", step_executor)
    graph.add_node("synthesizer", synthesizer)

    for name, node in WORKERS.items():
        graph.add_node(name, node)
        graph.add_conditional_edges(name, after_worker, ["summarize", END])

    graph.add_edge(START, "router")
    graph.add_conditional_edges(
        "router",
        after_router,
        ["retrieve", "planner", "step_executor", *WORKERS],
    )
    graph.add_conditional_edges("retrieve", lambda s: s["route"], ["chat", "document"])

    # Multi-step Plan-and-Execute loop
    graph.add_edge("planner", "step_executor")
    graph.add_conditional_edges("step_executor", verifier, ["step_executor", "synthesizer"])
    graph.add_conditional_edges("synthesizer", after_worker, ["summarize", END])

    graph.add_edge("summarize", END)
    return graph.compile(checkpointer=checkpointer)
