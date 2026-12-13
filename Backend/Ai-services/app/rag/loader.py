from io import BytesIO

from pypdf import PdfReader


class UnreadablePDF(ValueError):
    pass


def load_pages(data: bytes) -> list[tuple[int, str]]:
    """Return (page_number, text) for every page that has text."""
    try:
        reader = PdfReader(BytesIO(data))
        pages = [(n, (p.extract_text() or "").strip()) for n, p in enumerate(reader.pages, 1)]
    except Exception as error:
        raise UnreadablePDF("This file is not a readable PDF.") from error
    pages = [(n, text) for n, text in pages if text]
    if not pages:
        raise UnreadablePDF("No text found. Scanned PDFs are not supported yet.")
    return pages
