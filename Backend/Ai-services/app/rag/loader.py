"""Multi-format RAG document loader: PDF, DOCX, PPTX, Markdown/TXT, and AST/line-aware code."""
import ast
import re
from io import BytesIO
from pathlib import Path
from typing import Any

from pypdf import PdfReader


class UnreadablePDF(ValueError):
    """Kept for backward compatibility with existing error handlers."""


class UnreadableDocument(UnreadablePDF):
    pass


TEXT_EXTS = {".md", ".markdown", ".txt", ".rst", ".log"}
CODE_EXTS = {
    ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
    ".java", ".go", ".rs", ".c", ".cpp", ".h", ".hpp", ".cs",
    ".rb", ".php", ".sql", ".sh", ".ps1", ".json", ".yaml", ".yml",
    ".toml", ".xml", ".html", ".css",
}
TABULAR_EXTS = {".csv", ".tsv", ".xlsx", ".xls"}
SUPPORTED_RAG_EXTS = {".pdf", ".docx", ".pptx", *TEXT_EXTS, *CODE_EXTS, *TABULAR_EXTS}

_CODE_BOUNDARY_RE = re.compile(
    r"^(?:export\s+)?(?:async\s+)?(?:function|class|def|interface|type|const\s+\w+\s*=\s*(?:async\s*)?\(|struct|fn|func|public|private)\b"
)


def is_tabular_filename(filename: str) -> bool:
    return Path(filename or "").suffix.lower() in TABULAR_EXTS


def load_pages(data: bytes) -> list[tuple[int, str]]:
    """Backward-compatible PDF helper returning (page_number, text)."""
    try:
        reader = PdfReader(BytesIO(data))
        pages = [(n, (p.extract_text() or "").strip()) for n, p in enumerate(reader.pages, 1)]
    except Exception as error:
        raise UnreadablePDF("This file is not a readable PDF.") from error
    pages = [(n, text) for n, text in pages if text]
    if not pages:
        raise UnreadablePDF("No text found. Scanned PDFs are not supported yet.")
    return pages


def _load_docx(data: bytes) -> list[dict[str, Any]]:
    from docx import Document

    try:
        doc = Document(BytesIO(data))
    except Exception as error:
        raise UnreadableDocument("This file is not a readable DOCX document.") from error

    blocks: list[str] = []
    for p in doc.paragraphs:
        t = (p.text or "").strip()
        if not t:
            continue
        style_name = (p.style.name or "").lower() if p.style else ""
        if "heading" in style_name:
            blocks.append(f"## {t}")
        else:
            blocks.append(t)

    for tbl in doc.tables:
        rows = [[cell.text.strip().replace("\n", " ") for cell in row.cells] for row in tbl.rows]
        if rows:
            md_rows = ["| " + " | ".join(rows[0]) + " |", "| " + " | ".join("---" for _ in rows[0]) + " |"]
            md_rows += ["| " + " | ".join(r) + " |" for r in rows[1:]]
            blocks.append("\n".join(md_rows))

    if not blocks:
        raise UnreadableDocument("No readable text found in DOCX file.")

    # Group into logical ~2800-char sections
    sections: list[dict[str, Any]] = []
    buf: list[str] = []
    buf_len = 0
    sec_num = 1
    for blk in blocks:
        if blk.startswith("## ") and buf and buf_len > 600:
            sections.append({"page": sec_num, "text": "\n\n".join(buf), "kind": "docx_section"})
            sec_num += 1
            buf, buf_len = [], 0
        buf.append(blk)
        buf_len += len(blk)
        if buf_len >= 2800:
            sections.append({"page": sec_num, "text": "\n\n".join(buf), "kind": "docx_section"})
            sec_num += 1
            buf, buf_len = [], 0
    if buf:
        sections.append({"page": sec_num, "text": "\n\n".join(buf), "kind": "docx_section"})
    return sections


def _load_pptx(data: bytes) -> list[dict[str, Any]]:
    from pptx import Presentation

    try:
        prs = Presentation(BytesIO(data))
    except Exception as error:
        raise UnreadableDocument("This file is not a readable PPTX presentation.") from error

    slides: list[dict[str, Any]] = []
    for idx, slide in enumerate(prs.slides, 1):
        parts: list[str] = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                text = (shape.text_frame.text or "").strip()
                if text:
                    parts.append(text)
            if shape.has_table:
                rows = [[c.text.strip().replace("\n", " ") for c in r.cells] for r in shape.table.rows]
                if rows:
                    parts.append(
                        "\n".join(
                            ["| " + " | ".join(rows[0]) + " |", "| " + " | ".join("---" for _ in rows[0]) + " |"]
                            + ["| " + " | ".join(r) + " |" for r in rows[1:]]
                        )
                    )
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            notes = (slide.notes_slide.notes_text_frame.text or "").strip()
            if notes:
                parts.append(f"Speaker Notes: {notes}")
        joined = "\n\n".join(parts).strip()
        if joined:
            slides.append({"page": idx, "text": joined, "kind": "pptx_slide"})

    if not slides:
        raise UnreadableDocument("No readable text found in PPTX presentation.")
    return slides


def _chunk_lines(
    lines: list[str],
    *,
    start_line_offset: int = 1,
    max_chars: int = 1400,
    kind: str = "code",
    prefer_code_boundaries: bool = False,
) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    buf: list[str] = []
    buf_chars = 0
    chunk_start = start_line_offset

    for idx, line in enumerate(lines):
        line_no = start_line_offset + idx
        if (
            prefer_code_boundaries
            and buf
            and buf_chars >= max_chars // 2
            and _CODE_BOUNDARY_RE.match(line.strip())
        ):
            chunks.append(
                {
                    "page": chunk_start,
                    "text": "\n".join(buf).strip(),
                    "line_start": chunk_start,
                    "line_end": line_no - 1,
                    "kind": kind,
                }
            )
            buf, buf_chars, chunk_start = [], 0, line_no
        buf.append(line)
        buf_chars += len(line) + 1
        if buf_chars >= max_chars:
            chunks.append(
                {
                    "page": chunk_start,
                    "text": "\n".join(buf).strip(),
                    "line_start": chunk_start,
                    "line_end": line_no,
                    "kind": kind,
                }
            )
            # Keep 2 lines overlap for continuity
            overlap = buf[-2:] if len(buf) >= 2 else []
            buf = overlap[:]
            buf_chars = sum(len(l) + 1 for l in buf)
            chunk_start = max(start_line_offset, line_no - len(overlap) + 1)

    if buf and "\n".join(buf).strip():
        chunks.append(
            {
                "page": chunk_start,
                "text": "\n".join(buf).strip(),
                "line_start": chunk_start,
                "line_end": start_line_offset + len(lines) - 1,
                "kind": kind,
            }
        )
    return [c for c in chunks if c["text"]]


def _load_python_ast(text: str) -> list[dict[str, Any]]:
    lines = text.splitlines()
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return _chunk_lines(lines, kind="code_python", prefer_code_boundaries=True)

    units: list[dict[str, Any]] = []
    covered_lines: set[int] = set()

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            s = max(1, int(getattr(node, "lineno", 1)))
            e = max(s, int(getattr(node, "end_lineno", s)))
            for ln in range(s, e + 1):
                covered_lines.add(ln)
            snippet_lines = lines[s - 1 : e]
            snippet = "\n".join(snippet_lines)
            if len(snippet) <= 1800:
                units.append(
                    {
                        "page": s,
                        "text": snippet,
                        "line_start": s,
                        "line_end": e,
                        "kind": "code_python_ast",
                    }
                )
            else:
                units.extend(
                    _chunk_lines(
                        snippet_lines,
                        start_line_offset=s,
                        max_chars=1400,
                        kind="code_python_ast",
                        prefer_code_boundaries=True,
                    )
                )

    # Capture module-level imports/constants/code not inside top-level defs/classes
    misc_lines = [(i + 1, ln) for i, ln in enumerate(lines) if (i + 1) not in covered_lines and ln.strip()]
    if misc_lines:
        # Group contiguous misc regions
        group: list[str] = [misc_lines[0][1]]
        g_start = misc_lines[0][0]
        g_prev = g_start
        for ln_no, content in misc_lines[1:]:
            if ln_no <= g_prev + 3 and sum(len(x) + 1 for x in group) < 1200:
                group.append(content)
            else:
                units.append(
                    {"page": g_start, "text": "\n".join(group), "line_start": g_start, "line_end": g_prev, "kind": "code_python_ast"}
                )
                group, g_start = [content], ln_no
            g_prev = ln_no
        units.append(
            {"page": g_start, "text": "\n".join(group), "line_start": g_start, "line_end": g_prev, "kind": "code_python_ast"}
        )

    units.sort(key=lambda u: u["line_start"])
    return units or _chunk_lines(lines, kind="code_python", prefer_code_boundaries=True)


def _decode_text(data: bytes) -> str:
    if b"\x00" in data[:4096]:
        raise UnreadableDocument("Binary file content cannot be indexed as text.")
    return data.decode("utf-8", errors="replace").replace("\r\n", "\n")


def load_document(data: bytes, filename: str) -> tuple[list[dict[str, Any]], bool]:
    """Return (items, prechunked).

    When prechunked=True, items are already sized chunks with line_start/line_end.
    When prechunked=False, items are page/section dicts to be split via chunker.split_with_offsets.
    """
    ext = Path(filename or "").suffix.lower()
    if ext == ".pdf":
        return [{"page": n, "text": t, "kind": "pdf_page"} for n, t in load_pages(data)], False
    if ext == ".docx":
        return _load_docx(data), False
    if ext == ".pptx":
        return _load_pptx(data), False
    if ext == ".py":
        text = _decode_text(data)
        if not text.strip():
            raise UnreadableDocument("Python file is empty.")
        return _load_python_ast(text), True
    if ext in CODE_EXTS:
        text = _decode_text(data)
        if not text.strip():
            raise UnreadableDocument("Source file is empty.")
        return _chunk_lines(text.splitlines(), kind=f"code_{ext.lstrip('.')}", prefer_code_boundaries=True), True
    if ext in TEXT_EXTS:
        text = _decode_text(data)
        if not text.strip():
            raise UnreadableDocument("Text/Markdown file is empty.")
        # Line-aware chunks for crisp citation ranges
        return _chunk_lines(text.splitlines(), max_chars=1000, kind="markdown" if ext in (".md", ".markdown") else "text"), True
    raise UnreadableDocument(f"Unsupported file format: {ext or 'unknown'}")
