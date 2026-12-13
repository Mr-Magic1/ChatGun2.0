from app.config import MAX_CONTEXT_CHARS, TOP_K
from app.rag import embeddings, store


def retrieve(user_id: str, files: list[dict], query: str, mode: str) -> tuple[str, list[dict]]:
    """Return (context_text, sources) using only the given files."""
    if not files:
        return "", []
    names = {f["id"]: f["name"] for f in files}
    if mode == "whole":
        # every file gets an equal share, so one long PDF cannot push out the others
        share = MAX_CONTEXT_CHARS // len(names)
        blocks, sources = [], []
        for file_id, name in names.items():
            text, cut = "", False
            for row in store.all_chunks(user_id, file_id):
                block = f"[{name}, p. {row['page']}]\n{row['text']}\n\n"
                if len(text) + len(block) > share:
                    cut = True
                    break
                text += block
            if text:
                note = f"[{name}: rest of the file left out, too long]" if cut else ""
                blocks.append(text + note)
                sources.append({"file_id": file_id, "name": name, "page": None})
        return "\n\n".join(blocks), sources

    hits = store.search(user_id, list(names), embeddings.embed_query(query), TOP_K)
    context = "\n\n".join(f"[{names[h['file_id']]}, p. {h['page']}]\n{h['text']}" for h in hits)
    seen = dict.fromkeys((h["file_id"], h["page"]) for h in hits)
    return context, [{"file_id": f, "name": names[f], "page": p} for f, p in seen]
