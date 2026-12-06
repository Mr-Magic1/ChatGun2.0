from typing import TypedDict
from langgraph.graph import MessagesState  # MessagesState provides a messages field with a message-append reducer.
class ChatState(MessagesState):
    intent : str
    file_path : str | None
    file_type : str | None
    file_id: str | None

# State is the shared data structure that travels between different nodes in your graph.

'''

{
    "message": "25 * 40 + 100",
    "response": "",
    "intent": ""
}


{
    "message": "25 * 40 + 100",
    "response": "",
    "intent": "calculation"
}


{
    "message": "25 * 40 + 100",
    "response": "1100",
    "intent": "calculation"
}

'''

