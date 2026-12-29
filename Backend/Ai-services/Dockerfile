FROM python:3.11-slim

WORKDIR /app/Backend

RUN apt-get update && apt-get install -y --no-install-recommends git curl && rm -rf /var/lib/apt/lists/*

COPY . /app/Backend

WORKDIR /app/Backend/Ai-services
RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi && \
    pip install --no-cache-dir fastapi uvicorn pydantic python-dotenv requests "mcp<2" pymongo duckdb openpyxl pypdf python-docx python-pptx reportlab chromadb langgraph langchain-core langchain-google-genai langchain-openai langchain-ollama playwright pytest

ENV PYTHONUNBUFFERED=1
EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
