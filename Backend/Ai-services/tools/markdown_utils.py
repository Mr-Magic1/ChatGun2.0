def iter_markdown_blocks(content: str):
    """Yield (kind, text) tuples for headings, bullets, and body paragraphs."""
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("### "):
            yield "h3", line[4:].strip()
        elif line.startswith("## "):
            yield "h2", line[3:].strip()
        elif line.startswith("# "):
            yield "h1", line[2:].strip()
        elif line.startswith(("- ", "* ")):
            yield "bullet", line[2:].strip()
        else:
            yield "text", line
