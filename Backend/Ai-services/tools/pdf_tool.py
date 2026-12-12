import re
from pathlib import Path
from uuid import uuid4
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

from tools.markdown_utils import iter_markdown_blocks

OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)


def _format_inline_markup(text: str) -> str:
    return re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escape(text))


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

    heading_map = {
        "h1": (10, styles["Heading1"], 8),
        "h2": (8, styles["Heading2"], 6),
        "h3": (6, styles["Heading3"], 4),
    }

    story = [Paragraph(_format_inline_markup(clean_title), styles["Title"]), Spacer(1, 18)]

    for kind, text in iter_markdown_blocks(clean_content):
        formatted = _format_inline_markup(text)
        if kind in heading_map:
            before, style, after = heading_map[kind]
            story.extend([Spacer(1, before), Paragraph(formatted, style), Spacer(1, after)])
        elif kind == "bullet":
            story.append(Paragraph(f"&bull; {formatted}", bullet_style))
        else:
            story.extend([Paragraph(formatted, styles["BodyText"]), Spacer(1, 8)])

    pdf.build(story)
    return path
