
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field
from langchain_core.messages import AIMessage
from langchain_google_genai import ChatGoogleGenerativeAI

from config import GOOGLE_API_KEY
from graphs.state import ChatState, build_prompt_messages
from tools.docx_tool import generate_docx
from tools.image_generator import generate_image
from tools.pdf_tool import generate_pdf
from tools.ppt_tool import generate_pptx


llm = ChatGoogleGenerativeAI(
    model="gemini-3.5-flash-lite",
    google_api_key=GOOGLE_API_KEY,
)


class SlideContent(BaseModel):
    title: str
    bullets: list[str]


class DocumentPlan(BaseModel):
    file_type: Literal["pptx", "pdf", "docx"]
    title: str
    content: str = ""
    slides: list[SlideContent] = Field(default_factory=list)


class ImagePromptPlan(BaseModel):
    prompt: str = Field(
        description="A detailed, self-contained visual prompt for text-to-image generation"
    )


document_llm = llm.with_structured_output(DocumentPlan)
image_prompt_llm = llm.with_structured_output(ImagePromptPlan)


DOCUMENT_SYSTEM_PROMPT = """
You are a professional document content generator for ChatGun.

Understand the user's document request (including any recent conversation context for follow-ups) and create complete, well-organized content.

Rules:
1. Select "pptx" for PowerPoint, slides, or presentation requests.
2. Select "pdf" for PDF requests.
3. Select "docx" for Word document requests.
4. If no format is specified, choose "pdf".
5. For "pptx":
   - Generate 5-8 slides (or the exact number requested by the user) in `slides`, each with a clear `title` and 3-5 concise `bullets`.
   - Leave `content` empty.
6. For "pdf" and "docx":
   - Generate detailed, structured `content` using markdown headings (`#`, `##`, `###`), bullet points (`- `), and `**bold**` where helpful.
   - `content` must be comprehensive and non-empty.
7. Keep all content accurate, clear, and directly relevant to the user's topic.
""".strip()


IMAGE_SYSTEM_PROMPT = """
You are an expert visual prompt engineer for ChatGun's FLUX image generator.

Given the user's request and recent conversation context, write a single, vivid, self-contained text-to-image prompt.

Rules:
1. Describe the subject, setting, lighting, composition, colors, and artistic style clearly.
2. If the user is making a follow-up edit (e.g., "Make its background blue"), merge the previous image subject with the requested change into one complete prompt.
3. Output ONLY the visual prompt text — no explanations, quotes, or meta-commentary.
""".strip()


async def document_node(state: ChatState) -> dict:
    try:
        plan = await document_llm.ainvoke(
            build_prompt_messages(state, DOCUMENT_SYSTEM_PROMPT, max_recent=8)
        )

        if plan.file_type == "pptx":
            slides = [slide.model_dump() for slide in plan.slides]
            if not slides and plan.content.strip():
                slides = [
                    {
                        "title": plan.title or "Overview",
                        "bullets": [
                            line.strip()
                            for line in plan.content.splitlines()
                            if line.strip()
                        ][:6],
                    }
                ]
            path = generate_pptx(plan.title, slides)
        else:
            content = plan.content.strip()
            if not content and plan.slides:
                content = "\n\n".join(
                    f"## {s.title}\n" + "\n".join(f"- {b}" for b in s.bullets)
                    for s in plan.slides
                )
            if plan.file_type == "pdf":
                path = generate_pdf(plan.title, content)
            else:
                path = generate_docx(plan.title, content)

        return {
            "messages": [
                AIMessage(
                    content=f"Your {plan.file_type.upper()} document is ready: {plan.title}"
                )
            ],
            "file_path": str(path),
            "file_type": plan.file_type,
            "file_title": plan.title,
        }
    except Exception as e:
        return {
            "messages": [
                AIMessage(content=f"Failed to generate document: {str(e)}")
            ],
            "file_path": None,
            "file_type": None,
            "file_title": None,
        }


async def imageNode(state: ChatState) -> dict:
    try:
        prompt_plan = await image_prompt_llm.ainvoke(
            build_prompt_messages(state, IMAGE_SYSTEM_PROMPT, max_recent=6)
        )
        refined_prompt = (prompt_plan.prompt or "").strip() or str(state["messages"][-1].content)
        image_path = await generate_image(refined_prompt)
        file_type = Path(image_path).suffix.lower().lstrip(".")
        raw_user_prompt = " ".join(str(state["messages"][-1].content).split()).strip()
        image_title = raw_user_prompt[:80] if raw_user_prompt else "Generated Image"
        return {
            "messages": [
                AIMessage(content="Your image has been generated successfully.")
            ],
            "file_path": str(image_path),
            "file_type": file_type,
            "file_title": image_title,
        }
    except Exception as e:
        return {
            "messages": [
                AIMessage(content=f"Failed to generate image: {str(e)}")
            ],
            "file_path": None,
            "file_type": None,
            "file_title": None,
        }