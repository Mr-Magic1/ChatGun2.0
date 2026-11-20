
from typing import Literal

from pydantic import BaseModel, Field
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

from graphs.state import ChatState
from langchain_google_genai import ChatGoogleGenerativeAI
from fastapi.responses import FileResponse
from tools.docx_tool import generate_docx
from tools.pdf_tool import generate_pdf
from tools.ppt_tool import generate_pptx
from tools.image_generator import generate_image
from config import GOOGLE_API_KEY


llm = ChatGoogleGenerativeAI(
    model="gemini-3.5-flash-lite",
    google_api_key=GOOGLE_API_KEY
)

class SlideContent(BaseModel):
    title: str
    bullets: list[str]

class DocumentPlan(BaseModel):
    file_type: Literal["pptx", "pdf", "docx"]
    title: str
    content: str = ""
    slides: list[SlideContent] = Field(default_factory=list)


document_llm = llm.with_structured_output(DocumentPlan)

async def document_node(state : ChatState) -> ChatState:
    user_request = state['messages'][-1].content
    plan = await document_llm.ainvoke([
            SystemMessage(content="""
    You are a professional document content generator.

    Understand the user's document request and create complete,
    well-organized content.

    Rules:
    1. Select pptx for PowerPoint or presentation requests.
    2. Select pdf for PDF requests.
    3. Select docx for Word document requests.
    4. If no format is specified, choose pdf.
    5. For PPTX, generate 5-8 slides with useful titles and bullet points.
    6. For PDF and DOCX, generate detailed, structured content
    with headings and paragraphs.
    7. Keep the content relevant to the user's topic.
    """),
            HumanMessage(content=user_request)
        ])

    if plan.file_type == "pptx":
        slides = [
            slide.model_dump()
            for slide in plan.slides
        ]
        path = generate_pptx(plan.title, slides)

    elif plan.file_type == "pdf":
        path = generate_pdf(plan.title, plan.content)

    else:
        path = generate_docx(plan.title, plan.content)

    return {
        "messages": [
            AIMessage(
                content=f"Your {plan.file_type.upper()} document is ready: {plan.title}"
            )
        ],
        "file_path": str(path),
        "file_type": plan.file_type
    }

async def imageNode(state : ChatState) -> ChatState:
    user_prompt = state['messages'][-1].content
    image_path = await generate_image(user_prompt)
    return {
    "messages": [
        AIMessage(
            content="Your image has been generated successfully."
        )
    ],
    "file_path": str(image_path),
    "file_type": "png"
    }