
from pathlib import Path
from uuid import uuid4
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import ( SimpleDocTemplate, Paragraph, Spacer )

OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

def generate_pdf(title: str, content: str) -> Path:
    path = OUTPUT_DIR / f"{uuid4().hex}.pdf"

    pdf = SimpleDocTemplate( str(path),  pagesize=A4 )
    styles = getSampleStyleSheet()
    story = [  Paragraph(escape(title), styles["Title"]),  Spacer(1, 20) ]

    for paragraph in content.split("\n"):
        if paragraph.strip():
            story.append(
                Paragraph(escape(paragraph), styles["BodyText"])
            )
            story.append(Spacer(1, 10))
    pdf.build(story)

    return path
