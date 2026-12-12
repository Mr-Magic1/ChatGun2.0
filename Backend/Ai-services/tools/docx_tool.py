import re
from pathlib import Path
from uuid import uuid4
from docx import Document

from tools.markdown_utils import iter_markdown_blocks

OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)


def _add_formatted_runs(paragraph, text: str) -> None:
    for part in re.split(r"(\*\*.+?\*\*)", text):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            paragraph.add_run(part[2:-2]).bold = True
        else:
            paragraph.add_run(part)


def generate_docx(title: str, content: str) -> Path:
    clean_title = (title or "Untitled Document").strip() or "Untitled Document"
    clean_content = (content or "").strip()
    if not clean_content:
        raise ValueError("DOCX content cannot be empty")

    document = Document()
    document.add_heading(clean_title, level=0)

    heading_levels = {"h1": 1, "h2": 2, "h3": 3}

    for kind, text in iter_markdown_blocks(clean_content):
        if kind in heading_levels:
            document.add_heading(text, level=heading_levels[kind])
        elif kind == "bullet":
            _add_formatted_runs(document.add_paragraph(style="List Bullet"), text)
        else:
            _add_formatted_runs(document.add_paragraph(), text)

    path = OUTPUT_DIR / f"{uuid4().hex}.docx"
    document.save(path)
    return path
