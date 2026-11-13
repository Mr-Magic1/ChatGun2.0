from pathlib import Path
from uuid import uuid4
from docx import Document
from reportlab.lib.pagesizes import A4


OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

def generate_docx(title: str, content: str) -> Path:
    document = Document()
    document.add_heading(title, level=0)
    for paragraph in content.split("\n"):
        if paragraph.strip():
            document.add_paragraph(paragraph)

    path = OUTPUT_DIR / f"{uuid4().hex}.docx"
    document.save(path)

    return path