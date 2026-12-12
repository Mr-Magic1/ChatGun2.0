
import ast
import asyncio
import operator
from typing import Literal

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field

from graphs.document_node import document_node, imageNode, llm
from graphs.state import (
    KEEP_RECENT_MESSAGES,
    SUMMARY_THRESHOLD,
    ChatState,
    build_prompt_messages,
    get_unsummarized_messages,
)
from rag.vector_store import list_thread_documents, query_documents


# ============================================================
# STRUCTURED INTENT OUTPUT
# ============================================================

class IntentResult(BaseModel):

    intent: Literal[
        "chat",
        "calculation",
        "document",
        "image",
        "rag",
        "unknown"
    ] = Field(
        description="The user's intended action"
    )


intent_llm = llm.with_structured_output(IntentResult)


# ============================================================
# SUPERVISOR NODE
# ============================================================

async def superVisor(state: ChatState, config: RunnableConfig) -> dict:

    system_prompt = """
You are the intent classification engine for ChatGun.

Classify the user's CURRENT request into exactly one category:

- chat
- calculation
- document
- image
- rag
- unknown

Understand the user's actual intention.
Do not classify based only on keywords.

========================
1. CHAT
========================

Choose chat when the user wants information, explanations,
conversation, advice, coding help, or answers to questions.

This includes:

- General conversations and greetings.
- Questions about ChatGun's capabilities.
- Asking whether a feature is supported.
- Asking how a tool or feature works.
- Asking for explanations, tutorials, or suggestions.
- Programming questions and debugging.
- Questions about image, document, or calculation generation.

Examples:

"Can you generate images?" -> chat
"Can you create PDFs?" -> chat
"Do you support PowerPoint?" -> chat
"How does image generation work?" -> chat
"Explain machine learning." -> chat
"What is FLUX?" -> chat
"How do I calculate compound interest?" -> chat

IMPORTANT:
A general question about whether a capability exists is not
a request to execute that capability.

However, if the user provides a specific task, classify
according to the requested action, even if phrased as a question.

Examples:

"Can you generate an image of a dog?" -> image
"Can you create a PDF about AI?" -> document
"Can you calculate 25 * 30?" -> calculation

========================
2. CALCULATION
========================

Choose calculation when the user explicitly requests a
mathematical calculation or numerical computation.

Examples:

"Calculate 25 * 45." -> calculation
"What is 15 percent of 2500?" -> calculation
"Solve 2x + 5 = 15." -> calculation
"Find the average of 10, 20, 30." -> calculation

Do not choose calculation for conceptual explanations
or questions about mathematical methods.

========================
3. DOCUMENT
========================

Choose document when the user explicitly requests creation,
generation, preparation, or conversion of a document or file.

Supported formats include PDF, PPTX, and DOCX.

Examples:

"Create a PDF about AI." -> document
"Generate a PowerPoint on robotics." -> document
"Prepare a Word document for my resume." -> document
"Convert this content into PDF." -> document
"Create 10 slides about neural networks." -> document

Do not choose document when the user is merely asking
whether document generation is supported or how it works.

========================
4. IMAGE
========================

Choose image when the user explicitly requests creating,
generating, drawing, or editing an image.

Examples:

"Generate an image of a dog." -> image
"Draw a sunset." -> image
"Create a futuristic city illustration." -> image
"Make a logo for my company." -> image
"Generate a realistic portrait of a lion." -> image
"Change the background of this image to blue." -> image

Do not choose image when the user is:

- Asking whether image generation is supported.
- Asking how image generation works.
- Asking about image-generation models.
- Discussing images without requesting image creation.
- Asking for an explanation or description of an image.

Examples:

"Can you generate images?" -> chat
"Which model generates images?" -> chat
"How do you generate images?" -> chat
"What is an image diffusion model?" -> chat

========================
5. RAG (UPLOADED FILES / MEDIA Q&A)
========================

Choose rag when the user asks questions about, asks to summarize,
analyze, search, or extract information from uploaded files or media
(such as uploaded PDFs, PPTX slides, Word docs, text/code files,
images, videos, or audio files).

Examples:

"Summarize the uploaded PDF." -> rag
"What did the uploaded video talk about?" -> rag
"What text is shown in the uploaded image?" -> rag
"List the key points from my presentation." -> rag
"According to my document, what is the deadline?" -> rag

Do NOT choose rag if the user wants to CREATE a brand-new PDF/DOCX/PPTX
or generate a new image from scratch (those are document or image).

========================
6. UNKNOWN
========================

Choose unknown only when the request is genuinely
unintelligible or cannot reasonably fit any category.

Greetings, short messages, and normal conversations
must be classified as chat, not unknown.

========================
CONVERSATION CONTEXT
========================

Use previous conversation messages when necessary
to understand the current request.

Examples:

Previous: "Create a presentation about AI."
Current: "Make it 10 slides." -> document

Previous: "Generate an image of a cat."
Current: "Make its background blue." -> image

Previous: "Calculate 20 * 30."
Current: "Now multiply the result by 2." -> calculation

Always classify the CURRENT user request.
Do not repeat an earlier action unless the current message
requests it or clearly continues that action.

========================
IMPORTANT RULES
========================

1. Understand the complete meaning of the message.
2. Do not rely on keywords alone.
3. Distinguish capability questions from actual requests.
4. Use context for follow-up requests.
5. Prefer chat when no tool action is explicitly requested.
6. Never invent an action that the user did not request.
"""

    thread_id = config.get("configurable", {}).get("thread_id", "")
    uploaded_docs = await asyncio.to_thread(list_thread_documents, thread_id) if thread_id else []
    if uploaded_docs:
        system_prompt += f"\n\n[Uploaded files indexed in this thread: {', '.join(uploaded_docs)}]"

    try:
        result = await intent_llm.ainvoke(
            build_prompt_messages(state, system_prompt, max_recent=8)
        )
        intent = result.intent
    except Exception as e:
        print("Intent classification error:", e)
        intent = "chat"

    print("Detected intent:", intent)

    return {
        "intent": intent,
        "file_path": None,
        "file_type": None,
        "file_title": None,
        "rag_sources": [],
        "summarized_now": False,
    }


# ============================================================
# CHAT NODE
# ============================================================

CHAT_SYSTEM_PROMPT = """
You are ChatGun, a helpful, accurate, and concise AI assistant.

You can answer general questions, explain concepts, help with programming and debugging, and assist with everyday tasks.
If the user asks about your capabilities, let them know you can also perform calculations, generate documents (PDF, DOCX, PPTX), and create images when they ask for them.
""".strip()


async def chatNode(state: ChatState) -> dict:

    response = ""
    async for chunk in llm.astream(
        build_prompt_messages(state, CHAT_SYSTEM_PROMPT, max_recent=SUMMARY_THRESHOLD)
    ):
        if isinstance(chunk.content, str):
            response += chunk.content
        elif isinstance(chunk.content, list):
            for block in chunk.content:
                if isinstance(block, dict) and block.get("type") == "text":
                    response += block.get("text", "")
    return {
        "messages": [
            AIMessage(content=response)
        ]
    }


# ============================================================
# CALCULATOR
# ============================================================

CALC_SYSTEM_PROMPT = """
You are a mathematical expression extractor and solver for ChatGun.

Given the user's request and recent conversation context:
1. If the request can be evaluated as a pure arithmetic expression using numbers and +, -, *, /, //, %, **, and parentheses, put that exact Python arithmetic expression in `expression` (e.g. "2500 * 15 / 100").
2. If the request is a follow-up (e.g. "Now multiply the result by 2"), use the previous result from the conversation to form the arithmetic expression.
3. If it is an equation or multi-step problem (e.g. "Solve 2x + 5 = 15"), set `expression` to null and provide the clear step-by-step solution in `explanation`.
""".strip()


class CalculationPlan(BaseModel):
    expression: str | None = Field(
        default=None,
        description="Pure arithmetic expression evaluable in Python, or null if not directly expressible"
    )
    explanation: str = Field(
        default="",
        description="Brief step-by-step solution when expression is null"
    )


calc_llm = llm.with_structured_output(CalculationPlan)

allowed_operators = {

    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow

}


def safe_calculate(expression):

    def calculate(node):

        if isinstance(node, ast.Expression):

            return calculate(node.body)

        elif isinstance(node, ast.Constant):

            if type(node.value) not in (int, float):
                raise ValueError("Only numbers are allowed")

            return node.value

        elif isinstance(node, ast.BinOp):

            op_type = type(node.op)

            if op_type not in allowed_operators:
                raise ValueError("Operator not allowed")

            left = calculate(node.left)
            right = calculate(node.right)

            if op_type == ast.Pow and abs(right) > 10:
                raise ValueError("Exponent too large")

            result = allowed_operators[op_type](left, right)

            if abs(result) > 1e100:
                raise ValueError("Result too large")

            return result

        elif isinstance(node, ast.UnaryOp):

            if isinstance(node.op, ast.USub):
                return -calculate(node.operand)

            if isinstance(node.op, ast.UAdd):
                return calculate(node.operand)

            raise ValueError("Unary operator not allowed")

        raise ValueError("Invalid mathematical expression")

    if len(expression) > 200:
        raise ValueError("Expression too long")

    tree = ast.parse(expression, mode="eval")

    return calculate(tree)


async def calculator_node(state: ChatState) -> dict:
    raw_input = str(state["messages"][-1].content).strip()
    try:
        # Fast path for direct arithmetic expressions
        result = safe_calculate(raw_input)
        response = f"Result: {result}"
    except Exception:
        try:
            plan = await calc_llm.ainvoke(
                build_prompt_messages(state, CALC_SYSTEM_PROMPT, max_recent=6)
            )
            if plan.expression:
                result = safe_calculate(plan.expression.strip())
                response = f"Result: {result}"
            elif plan.explanation:
                response = plan.explanation
            else:
                response = "Calculation error: Could not evaluate the expression."
        except Exception as e:
            response = f"Calculation error: {str(e)}"

    return {
        "messages": [
            AIMessage(content=response)
        ]
    }


# ============================================================
# FALLBACK NODE
# ============================================================

FALLBACK_SYSTEM_PROMPT = """
You are ChatGun's fallback assistant.

The user's message could not be matched to a clear request.
Politely let them know you didn't quite understand, and briefly mention what you can help with:
- General questions and conversation
- Math calculations
- Generating documents (PDF, DOCX, PPTX)
- Generating images

Keep your reply brief and friendly.
""".strip()


FALLBACK_DEFAULT_REPLY = (
    "Sorry, I couldn't understand your request. I can help with general chat, "
    "calculations, document generation (PDF, DOCX, PPTX), and image generation."
)


async def fallBackNode(state: ChatState) -> dict:
    try:
        msg = await llm.ainvoke(
            build_prompt_messages(state, FALLBACK_SYSTEM_PROMPT, max_recent=4)
        )
        content = msg.content.strip() if isinstance(msg.content, str) and msg.content.strip() else FALLBACK_DEFAULT_REPLY
    except Exception:
        content = FALLBACK_DEFAULT_REPLY

    return {"messages": [AIMessage(content=content)]}


# ============================================================
# SUMMARIZATION NODE (SHORT-TERM MEMORY)
# ============================================================

SUMMARIZE_SYSTEM_PROMPT = """
You are a concise conversation memory summarizer for ChatGun.

Combine the existing summary (if provided) with the new messages into one clear, compact summary.
Preserve:
- User's goals, preferences, name, and constraints
- Key facts, numbers/calculation results, and decisions
- Any documents or images generated and their topics

Keep it under 180 words and omit filler greetings.
""".strip()


def _format_messages_for_summary(messages: list) -> str:
    lines = []
    for msg in messages:
        role = "User" if isinstance(msg, HumanMessage) or getattr(msg, "type", "") == "human" else "Assistant"
        content = msg.content
        if isinstance(content, list):
            content = " ".join(
                block.get("text", "")
                for block in content
                if isinstance(block, dict) and block.get("type") == "text"
            )
        text = str(content or "").strip()
        if text:
            lines.append(f"{role}: {text}")
    return "\n".join(lines)


async def summarize_node(state: ChatState) -> dict:
    summarized_count = state.get("summarized_count") or 0
    unsummarized = get_unsummarized_messages(state)
    split_at = len(unsummarized) - KEEP_RECENT_MESSAGES
    if split_at <= 0:
        return {"summarized_now": False}

    to_summarize = unsummarized[:split_at]
    existing_summary = (state.get("summary") or "").strip()
    transcript = _format_messages_for_summary(to_summarize)

    prompt_parts = []
    if existing_summary:
        prompt_parts.append(f"Existing summary:\n{existing_summary}")
    prompt_parts.append(f"New messages to condense:\n{transcript}")

    try:
        res = await llm.ainvoke([
            SystemMessage(content=SUMMARIZE_SYSTEM_PROMPT),
            HumanMessage(content="\n\n".join(prompt_parts)),
        ])
        new_summary = res.content if isinstance(res.content, str) else existing_summary
        new_summary = (new_summary or existing_summary).strip()
    except Exception as e:
        print("Summarization error:", e)
        new_summary = (
            f"{existing_summary}\n{transcript}".strip()[-800:]
            if transcript
            else existing_summary
        )

    return {
        "summary": new_summary,
        "summarized_count": summarized_count + split_at,
        "summarized_now": True,
    }


# ============================================================
# RAG NODE
# ============================================================

RAG_SYSTEM_PROMPT = """
You are ChatGun's Retrieval-Augmented Generation (RAG) assistant.

Answer the user's question using the retrieved excerpts from their uploaded files/media below.
Rules:
1. Ground your answer strictly in the retrieved context and cite source filenames when relevant.
2. If the retrieved context does not contain enough information to answer, clearly say what is missing rather than guessing.
3. Keep the response well-structured, accurate, and concise.
""".strip()


async def rag_node(state: ChatState, config: RunnableConfig) -> dict:
    thread_id = config.get("configurable", {}).get("thread_id", "")
    query = str(state["messages"][-1].content)
    hits = await asyncio.to_thread(query_documents, query, thread_id, 5)

    if not hits:
        return {
            "messages": [
                AIMessage(
                    content="I couldn't find any uploaded file content matching your question. Upload a PDF, PPTX, DOCX, image, video, or text file first, then ask me about it."
                )
            ],
            "rag_sources": [],
        }

    context_blocks = []
    seen_sources = {}
    for idx, hit in enumerate(hits, start=1):
        fname = hit.get("filename") or "uploaded_file"
        ftype = hit.get("file_type") or ""
        fid = hit.get("file_id")
        context_blocks.append(f"[Source {idx}: {fname} ({ftype})]\n{hit['text']}")
        if fid and fid not in seen_sources:
            seen_sources[fid] = {
                "file_id": fid,
                "filename": fname,
                "file_type": ftype,
            }

    rag_prompt = f"{RAG_SYSTEM_PROMPT}\n\n[Retrieved Context]\n" + "\n\n---\n\n".join(context_blocks)
    response = ""
    async for chunk in llm.astream(
        build_prompt_messages(state, rag_prompt, max_recent=SUMMARY_THRESHOLD)
    ):
        if isinstance(chunk.content, str):
            response += chunk.content
        elif isinstance(chunk.content, list):
            for block in chunk.content:
                if isinstance(block, dict) and block.get("type") == "text":
                    response += block.get("text", "")

    return {
        "messages": [AIMessage(content=response)],
        "rag_sources": list(seen_sources.values()),
    }


def route_intent(state: ChatState):
    intent = state["intent"]
    return intent if intent in ("chat", "calculation", "document", "image", "rag") else "unknown"


def should_summarize(state: ChatState):
    return "summarize" if len(get_unsummarized_messages(state)) > SUMMARY_THRESHOLD else "done"


# ============================================================
# LANGGRAPH WORKFLOW
# ============================================================

graph = StateGraph(ChatState)

# Register nodes
graph.add_node("supervisor", superVisor)
graph.add_node("chat", chatNode)
graph.add_node("calculation", calculator_node)
graph.add_node("unknown", fallBackNode)
graph.add_node("document", document_node)
graph.add_node("image", imageNode)
graph.add_node("rag", rag_node)
graph.add_node("summarize", summarize_node)


# Starting edge
graph.add_edge(START, "supervisor")


# Conditional routing
graph.add_conditional_edges(
    "supervisor",
    route_intent,
    {
        "chat": "chat",
        "calculation": "calculation",
        "document": "document",
        "image": "image",
        "rag": "rag",
        "unknown": "unknown"
    }
)


# After each worker, summarize older messages if unsummarized > SUMMARY_THRESHOLD (10)
for worker in ("chat", "calculation", "unknown", "document", "image", "rag"):
    graph.add_conditional_edges(
        worker,
        should_summarize,
        {
            "summarize": "summarize",
            "done": END,
        }
    )

graph.add_edge("summarize", END)


# ============================================================
# BUILD CHATBOT
# ============================================================

def build_chatbot(checkpointer):
    print(graph)
    return graph.compile(
        checkpointer=checkpointer
    )
