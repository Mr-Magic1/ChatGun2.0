from fastapi import FastAPI , HTTPException
from pydantic import BaseModel , Field

from dotenv import load_dotenv
from graphs.chatbot_graph import chatbot
load_dotenv()

app = FastAPI(
    title = "ChatGun AI SERVICE",
    description = "AI backend for ChatGun 2.0"
)

@app.get('/')
async def root():
    return {
        "status" : "Success",
        "message " : "ChatGun Ai service is running"
    }


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=10000)

@app.post("/chat")
def chat(request : ChatRequest):
    try:
        result = chatbot.invoke({"message": request.message})
        return {
            "success" :"true" , 
            "response": result["response"],
            "intent": result["intent"]
        }
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=str(e)
        )