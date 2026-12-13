from app.rag import chunker, embeddings, loader, store


def index_pdf(user_id: str, file_id: str, data: bytes) -> dict:
    pages = loader.load_pages(data)
    chunks = [{"page": n, "text": t} for n, text in pages for t in chunker.split(text)]
    vectors = embeddings.embed_documents([c["text"] for c in chunks])
    store.add(user_id, file_id, chunks, vectors)
    return {"pages": len(pages), "chunks": len(chunks)}
