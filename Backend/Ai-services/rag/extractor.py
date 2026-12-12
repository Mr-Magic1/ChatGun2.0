import mimetypes
import tempfile
import time
from io import BytesIO
from pathlib import Path

from docx import Document as DocxDocument
from google import genai
from google.genai import types
from pptx import Presentation
from pypdf import PdfReader

from config import GOOGLE_API_KEY

MULTIMODAL_MODEL = "gemini-3.5-flash-lite"

TEXT_EXTENSIONS = {
    ".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml",
    ".py", ".js", ".jsx", ".ts", ".tsx", ".html", ".css", ".sql",
    ".sh", ".bat", ".ps1", ".log", ".ini", ".toml", ".env",
}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".avi", ".mkv", ".m4v"}
AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".ogg", ".aac", ".flac"}


def _get_genai_client() -> genai.Client:
    return genai.Client(api_key=GOOGLE_API_KEY)


def _extract_pdf(raw_bytes: bytes) -> str:
    reader = PdfReader(BytesIO(raw_bytes))
    pages = []
    for idx, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            pages.append(f"[Page {idx}]\n{text}")
    return "\n\n".join(pages)


def _extract_docx(raw_bytes: bytes) -> str:
    doc = DocxDocument(BytesIO(raw_bytes))
    parts = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
            if row_text:
                parts.append(row_text)
    return "\n".join(parts)


def _extract_pptx(raw_bytes: bytes) -> str:
    prs = Presentation(BytesIO(raw_bytes))
    slides_text = []
    for idx, slide in enumerate(prs.slides, start=1):
        items = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                txt = "\n".join(p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip())
                if txt:
                    items.append(txt)
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                items.append(f"Notes: {notes}")
        if items:
            slides_text.append(f"[Slide {idx}]\n" + "\n".join(items))
    return "\n\n".join(slides_text)


def _extract_multimodal(raw_bytes: bytes, filename: str, mime_type: str, kind: str) -> str:
    client = _get_genai_client()
    prompt = (
        "Analyze this image thoroughly for search and question-answering. "
        "Describe all subjects, scenes, charts, diagrams, layout, and transcribe any visible text (OCR) verbatim."
        if kind == "image"
        else f"Analyze this {kind} thoroughly for search and question-answering. "
        "Provide a detailed summary, key topics, and a timestamped transcript of spoken words and important visual events or on-screen text."
    )

    gen_config = types.GenerateContentConfig(
        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True)
    )

    if len(raw_bytes) <= 18 * 1024 * 1024:
        response = client.models.generate_content(
            model=MULTIMODAL_MODEL,
            contents=[
                types.Part.from_bytes(data=raw_bytes, mime_type=mime_type),
                prompt,
            ],
            config=gen_config,
        )
        return (response.text or "").strip()

    suffix = Path(filename).suffix or ".bin"
    tmp_path = None
    uploaded = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp.write(raw_bytes)
            tmp_path = tmp.name

        uploaded = client.files.upload(file=tmp_path, config={"mime_type": mime_type})
        while getattr(uploaded.state, "name", "") == "PROCESSING":
            time.sleep(2)
            uploaded = client.files.get(name=uploaded.name)

        response = client.models.generate_content(
            model=MULTIMODAL_MODEL,
            contents=[uploaded, prompt],
            config=gen_config,
        )
        return (response.text or "").strip()
    finally:
        if uploaded:
            try:
                client.files.delete(name=uploaded.name)
            except Exception:
                pass
        if tmp_path:
            Path(tmp_path).unlink(missing_ok=True)


def extract_text_from_file(raw_bytes: bytes, filename: str, mime_type: str = "") -> str:
    suffix = Path(filename).suffix.lower()
    resolved_mime = (
        (mime_type or "").split(";")[0].strip().lower()
        or mimetypes.guess_type(filename)[0]
        or "application/octet-stream"
    )

    if suffix == ".pdf" or resolved_mime == "application/pdf":
        text = _extract_pdf(raw_bytes)
        if not text:
            # Scanned PDF fallback via Gemini multimodal
            text = _extract_multimodal(raw_bytes, filename, "application/pdf", "document")
        return text

    if suffix == ".docx" or "wordprocessingml" in resolved_mime:
        return _extract_docx(raw_bytes)

    if suffix == ".pptx" or "presentationml" in resolved_mime:
        return _extract_pptx(raw_bytes)

    if suffix in TEXT_EXTENSIONS or resolved_mime.startswith("text/"):
        try:
            return raw_bytes.decode("utf-8").strip()
        except UnicodeDecodeError:
            return raw_bytes.decode("latin-1", errors="ignore").strip()

    if suffix in IMAGE_EXTENSIONS or resolved_mime.startswith("image/"):
        return _extract_multimodal(raw_bytes, filename, resolved_mime, "image")

    if suffix in VIDEO_EXTENSIONS or resolved_mime.startswith("video/"):
        return _extract_multimodal(raw_bytes, filename, resolved_mime, "video")

    if suffix in AUDIO_EXTENSIONS or resolved_mime.startswith("audio/"):
        return _extract_multimodal(raw_bytes, filename, resolved_mime, "audio")

    return f"Uploaded file metadata: {filename} ({resolved_mime}, {len(raw_bytes)} bytes)."
