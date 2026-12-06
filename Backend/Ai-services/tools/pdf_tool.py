
import re
from pathlib import Path
from uuid import uuid4
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)


def _format_inline_markup(text: str) -> str:
    """Escape XML entities and convert basic markdown bold to ReportLab tags."""
    escaped = escape(text)
    return re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)


def generate_pdf(title: str, content: str) -> Path:
    clean_title = (title or "Untitled Document").strip() or "Untitled Document"
    clean_content = (content or "").strip()
    if not clean_content:
        raise ValueError("PDF content cannot be empty")

    path = OUTPUT_DIR / f"{uuid4().hex}.pdf"
    pdf = SimpleDocTemplate(str(path), pagesize=A4)
    styles = getSampleStyleSheet()
    bullet_style = ParagraphStyle(
        "BulletItem",
        parent=styles["BodyText"],
        leftIndent=18,
        firstLineIndent=-10,
        spaceAfter=4,
    )

    story = [Paragraph(_format_inline_markup(clean_title), styles["Title"]), Spacer(1, 18)]

    for raw_line in clean_content.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if line.startswith("### "):
            story.append(Spacer(1, 6))
            story.append(Paragraph(_format_inline_markup(line[4:].strip()), styles["Heading3"]))
            story.append(Spacer(1, 4))
        elif line.startswith("## "):
            story.append(Spacer(1, 8))
            story.append(Paragraph(_format_inline_markup(line[3:].strip()), styles["Heading2"]))
            story.append(Spacer(1, 6))
        elif line.startswith("# "):
            story.append(Spacer(1, 10))
            story.append(Paragraph(_format_inline_markup(line[2:].strip()), styles["Heading1"]))
            story.append(Spacer(1, 8))
        elif line.startswith(("- ", "* ")):
            bullet_text = _format_inline_markup(line[2:].strip())
            story.append(Paragraph(f"&bull; {bullet_text}", bullet_style))
        else:
            story.append(Paragraph(_format_inline_markup(line), styles["BodyText"]))
            story.append(Spacer(1, 8))

    pdf.build(story)
    return path
