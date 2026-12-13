from functools import lru_cache

from langchain_google_genai import ChatGoogleGenerativeAI

from app.config import CHAT_MODEL, GOOGLE_API_KEY


@lru_cache
def get_llm():
    return ChatGoogleGenerativeAI(model=CHAT_MODEL, google_api_key=GOOGLE_API_KEY)
