from langchain_google_genai import ChatGoogleGenerativeAI

import ast
import operator

from config import GOOGLE_API_KEY
from graphs.state import ChatState

from langchain_core.messages import AIMessage , HumanMessage
from langgraph.graph import StateGraph , START , END
from graphs.document_node import document_node , imageNode
llm = ChatGoogleGenerativeAI(
    model = "gemini-3.5-flash-lite" ,
    google_api_key=GOOGLE_API_KEY,
)


async def superVisor(state: ChatState) -> ChatState:
    userMessage = state['messages'][-1].content 
    prompt = f"""
    Classify the user's request into exactly one category:

    1. chat
    Normal conversation and questions.

    2. calculation
    Mathematical calculations and arithmetic expressions.

    3. document
    Requests to create or generate PDF, PPTX,
    PowerPoint, DOCX, Word documents, reports,
    presentations, or similar files.

    4. image
    Generating or Creating a new image , arts , illustration 

    5. unknown
    Requests that do not fit the categories.

    Return ONLY one word:
    chat, calculation, document, image , or unknown.

    User request: {userMessage}
    """

    result =await  llm.ainvoke(prompt)
    intent = result.text.strip().lower()
    print("Detected intent:", intent)

    if intent not in ["chat", "calculation","document","image", "unknown"]:
        intent = "unknown"

    return {"intent": intent}

async def chatNode(state: ChatState) -> ChatState:
    response = ""

    async for chunk in llm.astream(state['messages']):
        response += chunk.text

    return {
        "messages": [
            AIMessage(content=response)
        ]
    }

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



def calculator_node(state: ChatState):
    try:
        result = safe_calculate(state["messages"][-1].content)
        response = f"Result: {result}"

    except Exception as e:
        response = f"Calculation error: {str(e)}"

    return {
        "messages": [
            AIMessage(content=response)
        ]
    }


def fallBackNode(state : ChatState):
    return {
        "messages": [
            AIMessage(content="Sorry there is no specific tool to answer your query")
        ]
    }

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

graph = StateGraph(ChatState)

graph.add_node("supervisor" , superVisor)
graph.add_node("chat" , chatNode)
graph.add_node("calculation" , calculator_node)
graph.add_node("unknown" , fallBackNode)
graph.add_node("document", document_node)
graph.add_node("image",imageNode)
graph.add_edge(START , "supervisor")
graph.add_conditional_edges("supervisor" , route_intent , {"chat":"chat" , "calculation":"calculation" ,"unknown":"unknown" ,"document":"document" , "image":"image"} )

graph.add_edge("chat" , END)
graph.add_edge("calculation" , END)
graph.add_edge("unknown" , END)
graph.add_edge("document",END)
graph.add_edge("image",END)
def build_chatbot(checkpointer):
    return graph.compile(checkpointer=checkpointer)