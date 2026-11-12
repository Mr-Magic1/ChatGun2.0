
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from dotenv import load_dotenv

from graphs.chatbot_graph import build_chatbot
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

load_dotenv()


# 1. Application lifespan
@asynccontextmanager
async def lifespan(app: FastAPI):
    async with AsyncSqliteSaver.from_conn_string(  "chatgun_checkpoints.sqlite" ) as checkpointer:
        await checkpointer.setup()
        app.state.chatbot = build_chatbot(checkpointer)
        yield

# 2. FastAPI application
app = FastAPI(
    title="ChatGun AI SERVICE",
    description="AI backend for ChatGun 2.0",
    lifespan=lifespan
)

# 3. Request model
class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=10000)
    thread_id: str = Field(min_length=1, max_length=200)

# 4. Root endpoint
@app.get("/")
async def root():
    return {
        "status": "Success",
        "message": "ChatGun AI service is running"
    }


# 5. Normal chat endpoint
@app.post("/chat")
async def chat(request: ChatRequest):
    config = { "configurable": { "thread_id": request.thread_id } }
    try:
        result = await app.state.chatbot.ainvoke(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": request.message
                    }
                ]
            },
            config=config
        )

        return {
            "success": True,
            "response": result["messages"][-1].content,
            "thread_id": request.thread_id,
            "intent": result["intent"]
        }

    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=str(e)
        )


# 6. Streaming chat endpoint
@app.post("/chat/stream")
async def chatStream(request: ChatRequest):

    config = { "configurable": {  "thread_id": request.thread_id} }
    async def generate():
        async for chunk, metadata in app.state.chatbot.astream(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": request.message
                    }
                ]
            },
            config=config,
            stream_mode="messages"
        ):
            # Ignore supervisor and other nodes
            if metadata.get("langgraph_node") != "chat":
                continue

            if isinstance(chunk.content, str) and chunk.content:    
                yield chunk.content

    try:
        return StreamingResponse(
            generate(),
            media_type="text/plain; charset=utf-8"
        )

    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=str(e)
        )
