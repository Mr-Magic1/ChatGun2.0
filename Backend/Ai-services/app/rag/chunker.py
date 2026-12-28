from app.config import CHUNK_OVERLAP, CHUNK_SIZE


def split_with_offsets(
    text: str,
    size: int = CHUNK_SIZE,
    overlap: int = CHUNK_OVERLAP,
) -> list[dict]:
    """Cut text into overlapping chunks while preserving exact (char_start, char_end) offsets."""
    if not text:
        return []
    chunks, start = [], 0
    length = len(text)
    while start < length:
        end = min(start + size, length)
        if end < length:
            cut = max(text.rfind(mark, start + size // 2, end) for mark in ("\n\n", ". ", "\n", " "))
            if cut != -1:
                end = cut + 1
        raw = text[start:end]
        lead = len(raw) - len(raw.lstrip())
        stripped = raw.strip()
        if stripped:
            c_start = start + lead
            c_end = c_start + len(stripped)
            chunks.append({"text": stripped, "char_start": c_start, "char_end": c_end})
        if end == length:
            break
        start = max(start + 1, end - overlap)
    return chunks


def split(text: str, size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP) -> list[str]:
    """Cut text into overlapping pieces, preferring paragraph or sentence ends."""
    return [c["text"] for c in split_with_offsets(text, size=size, overlap=overlap)]
