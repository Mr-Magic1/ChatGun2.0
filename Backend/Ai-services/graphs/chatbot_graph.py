
from langchain_google_genai import ChatGoogleGenerativeAI

import ast
import operator

from typing import Literal
from pydantic import BaseModel, Field

from config import GOOGLE_API_KEY
from graphs.state import ChatState

from langchain_core.messages import (
    AIMessage,
    HumanMessage,
    SystemMessage
)

from langgraph.graph import StateGraph, START, END

from graphs.document_node import document_node, imageNode


# ============================================================
# LLM CONFIGURATION
# ============================================================

llm = ChatGoogleGenerativeAI(
    model="gemini-3.5-flash-lite",
    google_api_key=GOOGLE_API_KEY,
)


# ============================================================
# STRUCTURED INTENT OUTPUT
# ============================================================

class IntentResult(BaseModel):

    intent: Literal[
        "chat",
        "calculation",
        "document",
        "image",
        "unknown"
    ] = Field(
        description="The user's intended action"
    )


intent_llm = llm.with_structured_output(IntentResult)


# ============================================================
# SUPERVISOR NODE
# ============================================================

async def superVisor(state: ChatState) -> ChatState:

    system_prompt = """
You are the intent classification engine for ChatGun.

Classify the user's CURRENT request into exactly one category:

- chat
- calculation
- document
- image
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
5. UNKNOWN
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

    # Use recent conversation context
    conversation = state["messages"][-8:]

    try:

        result = await intent_llm.ainvoke([
            SystemMessage(content=system_prompt),
            *conversation
        ])

        intent = result.intent

    except Exception as e:

        print("Intent classification error:", e)

        # Safe fallback
        intent = "chat"

    print("Detected intent:", intent)

    return {
        "intent": intent,
        "file_path": None,
        "file_type": None,
        "file_id": None,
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
    async for chunk in llm.astream([
        SystemMessage(content=CHAT_SYSTEM_PROMPT),
        *state["messages"][-20:],
    ]):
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
            plan = await calc_llm.ainvoke([
                SystemMessage(content=CALC_SYSTEM_PROMPT),
                *state["messages"][-6:],
            ])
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


async def fallBackNode(state: ChatState) -> dict:
    try:
        msg = await llm.ainvoke([
            SystemMessage(content=FALLBACK_SYSTEM_PROMPT),
            *state["messages"][-4:],
        ])
        content = msg.content if isinstance(msg.content, str) and msg.content.strip() else (
            "Sorry, I couldn't understand your request. I can help with general chat, "
            "calculations, document generation (PDF, DOCX, PPTX), and image generation."
        )
    except Exception:
        content = (
            "Sorry, I couldn't understand your request. I can help with general chat, "
            "calculations, document generation (PDF, DOCX, PPTX), and image generation."
        )

    return {
        "messages": [
            AIMessage(content=content)
        ]
    }


# ============================================================
# ROUTING
# ============================================================

def route_intent(state: ChatState):

    intent = state["intent"]

    if intent == "chat":
        return "chat"

    elif intent == "calculation":
        return "calculation"

    elif intent == "document":
        return "document"

    elif intent == "image":
        return "image"

    return "unknown"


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
        "unknown": "unknown"
    }
)


# Connect nodes to END
graph.add_edge("chat", END)
graph.add_edge("calculation", END)
graph.add_edge("unknown", END)
graph.add_edge("document", END)
graph.add_edge("image", END)


# ============================================================
# BUILD CHATBOT
# ============================================================

def build_chatbot(checkpointer):

    return graph.compile(
        checkpointer=checkpointer
    )
