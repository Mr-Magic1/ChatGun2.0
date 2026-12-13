import re
from xml.sax.saxutils import escape

from docx import Document
from pptx import Presentation
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate

from tools.output import new_path

MIME = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


def blocks(markdown: str):
    """Yield (kind, text) where kind is h1, h2, h3, bullet or text."""
    for line in filter(None, (raw.strip() for raw in markdown.splitlines())):
        heading = re.match(r"(#{1,3}) +(.*)", line)
        if heading:
            yield f"h{len(heading[1])}", heading[2]
        elif line.startswith(("- ", "* ")):
            yield "bullet", line[2:]
        else:
            yield "text", line


def _pdf(path, title, markdown):
    styles = getSampleStyleSheet()
    names = {"h1": "Heading1", "h2": "Heading2", "h3": "Heading3", "text": "BodyText", "bullet": "BodyText"}

    def rich(text):
        return re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escape(text))

    story = [Paragraph(rich(title), styles["Title"])]
    for kind, text in blocks(markdown):
        bullet = "•" if kind == "bullet" else None
        story.append(Paragraph(rich(text), styles[names[kind]], bulletText=bullet))
    SimpleDocTemplate(str(path), pagesize=A4).build(story)


def _docx(path, title, markdown):
    doc = Document()
    doc.add_heading(title, level=0)
    for kind, text in blocks(markdown):
        if kind.startswith("h"):
            doc.add_heading(text, level=int(kind[1]))
            continue
        paragraph = doc.add_paragraph(style="List Bullet" if kind == "bullet" else None)
        for i, part in enumerate(re.split(r"\*\*(.+?)\*\*", text)):
            paragraph.add_run(part).bold = i % 2 == 1
    doc.save(path)


def _pptx(path, title, markdown):
    slides = []  # [heading, [lines]]
    for kind, text in blocks(markdown):
        if kind in ("h1", "h2"):
            slides.append([text, []])
        else:
            if not slides:
                slides.append([title, []])
            cleaned = text[2:] if kind == "bullet" else text
            slides[-1][1].append(cleaned.replace("**", ""))

    deck = Presentation()
    deck.slides.add_slide(deck.slide_layouts[0]).shapes.title.text = title
    for heading, lines in slides:
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text = heading
        slide.placeholders[1].text = "\n".join(lines)
    deck.save(path)


def create(format: str, title: str, markdown: str):
    if not markdown.strip():
        raise ValueError("Document content is empty")
    path = new_path(format)
    {"pdf": _pdf, "docx": _docx, "pptx": _pptx}[format](path, title, markdown)
    return path
