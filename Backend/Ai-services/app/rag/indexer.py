"""Multi-format RAG indexer routing CSV/Excel to DuckDB and documents/code to ChromaDB + FTS5."""
from pathlib import Path
from typing import Any

from app.rag import bm25, chunker, embeddings, loader, store, tables


def index_file(user_id: str, file_id: str, data: bytes, filename: str = "document.pdf") -> dict[str, Any]:
    """Index any supported document, code file, or CSV/Excel spreadsheet."""
    safe_name = (filename or "document.pdf").strip() or "document.pdf"
    file_type = Path(safe_name).suffix.lower().lstrip(".") or "pdf"

    # CSV / TSV / Excel -> DuckDB SQL tables + compact schema summary chunk(s)
    if loader.is_tabular_filename(safe_name):
        try:
            reg = tables.register_tabular_file(user_id, file_id, data, safe_name)
        except Exception as exc:
            raise loader.UnreadableDocument(f"Could not parse spreadsheet: {exc}") from exc

        chunks = [
            {
                "page": idx,
                "text": tables.format_table_schema_text(t, safe_name),
                "kind": "duckdb_table_schema",
                "table_name": t["table_name"],
                "filename": safe_name,
                "file_type": file_type,
            }
            for idx, t in enumerate(reg["tables"], 1)
        ]
        vectors = embeddings.embed_documents([c["text"] for c in chunks])
        store.add(user_id, file_id, chunks, vectors)
        bm25.replace_file_chunks(user_id, file_id, chunks)
        return {
            "pages": len(reg["tables"]),
            "chunks": len(chunks),
            "tables": reg["table_names"],
            "file_type": file_type,
            "mode": "duckdb",
        }

    # Remove stale DuckDB tables if a file_id was somehow replaced with non-tabular content
    tables.delete_tables_for_file(user_id, file_id)

    items, prechunked = loader.load_document(data, safe_name)
    if prechunked:
        chunks = [
            {
                **item,
                "filename": safe_name,
                "file_type": file_type,
            }
            for item in items
        ]
    else:
        chunks = []
        for item in items:
            for part in chunker.split_with_offsets(item["text"]):
                chunks.append(
                    {
                        "page": item["page"],
                        "text": part["text"],
                        "char_start": part["char_start"],
                        "char_end": part["char_end"],
                        "kind": item.get("kind") or "text",
                        "filename": safe_name,
                        "file_type": file_type,
                    }
                )

    if not chunks:
        raise loader.UnreadableDocument("No indexable text chunks could be extracted.")

    vectors = embeddings.embed_documents([c["text"] for c in chunks])
    store.add(user_id, file_id, chunks, vectors)
    bm25.replace_file_chunks(user_id, file_id, chunks)
    return {
        "pages": len(items),
        "chunks": len(chunks),
        "tables": [],
        "file_type": file_type,
        "mode": "hybrid",
    }


def index_pdf(user_id: str, file_id: str, data: bytes) -> dict[str, Any]:
    """Backward-compatible helper for PDF indexing."""
    return index_file(user_id, file_id, data, filename="document.pdf")
