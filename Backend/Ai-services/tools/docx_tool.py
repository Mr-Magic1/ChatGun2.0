import re
from pathlib import Path
from uuid import uuid4
from docx import Document


OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)


def _add_formatted_runs(paragraph, text: str) -> None:
    """Add text to a docx paragraph, rendering **bold** segments as bold runs."""
    parts = re.split(r"(\*\*.+?\*\*)", text)
    for part in parts:
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            run = paragraph.add_run(part[2:-2])
            run.bold = True
        else:
            paragraph.add_run(part)


def generate_docx(title: str, content: str) -> Path:
    clean_title = (title or "Untitled Document").strip() or "Untitled Document"
    clean_content = (content or "").strip()
    if not clean_content:
        raise ValueError("DOCX content cannot be empty")

    document = Document()
    document.add_heading(clean_title, level=0)

    for raw_line in clean_content.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if line.startswith("### "):
            document.add_heading(line[4:].strip(), level=3)
        elif line.startswith("## "):
            document.add_heading(line[3:].strip(), level=2)
        elif line.startswith("# "):
            document.add_heading(line[2:].strip(), level=1)
        elif line.startswith(("- ", "* ")):
            p = document.add_paragraph(style="List Bullet")
            _add_formatted_runs(p, line[2:].strip())
        else:
            p = document.add_paragraph()
            _add_formatted_runs(p, line)

    path = OUTPUT_DIR / f"{uuid4().hex}.docx"
    document.save(path)
    return path