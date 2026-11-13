from pathlib import Path
from uuid import uuid4
from pptx import Presentation
from reportlab.lib.pagesizes import A4


OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

def generate_pptx(title: str, slides: list[dict]) -> Path:
    prs = Presentation()
    for slide_data in slides:
        slide = prs.slides.add_slide(  prs.slide_layouts[1]  )
        slide.shapes.title.text = slide_data["title"]
        body = slide.placeholders[1].text_frame
        body.clear()
        for i, bullet in enumerate(slide_data["bullets"]):
            paragraph = (
                body.paragraphs[0]
                if i == 0
                else body.add_paragraph()
            )
            paragraph.text = bullet
            paragraph.level = 0

    prs.core_properties.title = title

    path = OUTPUT_DIR / f"{uuid4().hex}.pptx"
    prs.save(path)


    return path