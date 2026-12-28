import { useEffect, useMemo, useState } from "react";
import { fetchFileChunks, getErrorMessage } from "../utils/axios.jsx";
import { CloseIcon } from "./Icons.jsx";
import SearchInput from "./ui/SearchInput.jsx";

function formatLocationLabel(chunk) {
  if (chunk.kind === "pptx_slide") return `Slide ${chunk.page}`;
  if (chunk.kind === "duckdb_table_schema" && chunk.table_name) {
    return `Table: ${chunk.table_name}`;
  }
  if (chunk.line_start != null && chunk.line_end != null) {
    return `Lines ${chunk.line_start}-${chunk.line_end}`;
  }
  if (chunk.kind === "docx_section") return `Section ${chunk.page}`;
  return `Page ${chunk.page}`;
}

export default function ChunksModal({ file, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!file) return undefined;
    let cancelled = false;
    fetchFileChunks(file.file_id, 250)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setError("");
        }
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Could not load indexed chunks."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  const filteredChunks = useMemo(() => {
    const list = data?.chunks || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => (c.text || "").toLowerCase().includes(q));
  }, [data, search]);

  if (!file) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Indexed chunks for ${file.display_name || file.filename}`}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              Indexed Chunks — {file.display_name || file.filename}
            </h2>
            {data && (
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {data.total_chunks} chunk{data.total_chunks === 1 ? "" : "s"}
                {data.tables?.length
                  ? ` · ${data.tables.length} DuckDB table${data.tables.length === 1 ? "" : "s"}`
                  : ""}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chunks modal"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-slate-200 px-5 py-2.5 dark:border-slate-800">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Filter chunks by text..."
          />
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="space-y-2.5">
              {[1, 2, 3].map((k) => (
                <div
                  key={k}
                  className="h-20 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800"
                />
              ))}
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </div>
          ) : (
            <>
              {data?.tables?.length > 0 && (
                <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3 dark:border-teal-500/30 dark:bg-teal-500/10">
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-teal-800 dark:text-teal-300">
                    Registered DuckDB SQL Tables
                  </p>
                  <div className="space-y-2">
                    {data.tables.map((t) => (
                      <div
                        key={t.table_name}
                        className="rounded-lg border border-teal-200/80 bg-white p-2.5 text-xs dark:border-teal-500/30 dark:bg-slate-900"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-teal-800 dark:text-teal-300">
                            {t.table_name}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            Sheet: {t.sheet_name} · {t.row_count} rows
                          </span>
                        </div>
                        <p className="mt-1 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                          {(t.columns || []).map((c) => `${c.name}: ${c.dtype}`).join(", ")}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {filteredChunks.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  No indexed chunks match your filter.
                </p>
              ) : (
                filteredChunks.map((chunk, idx) => (
                  <div
                    key={chunk.chunk_id || idx}
                    className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-800/40"
                  >
                    <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono font-semibold text-white dark:bg-slate-100 dark:text-slate-900">
                        #{chunk.order ?? idx}
                      </span>
                      <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                        {formatLocationLabel(chunk)}
                      </span>
                      {chunk.kind && (
                        <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                          {chunk.kind}
                        </span>
                      )}
                      {chunk.char_start != null && chunk.char_end != null && (
                        <span className="text-slate-400 dark:text-slate-500">
                          chars {chunk.char_start}-{chunk.char_end}
                        </span>
                      )}
                    </div>
                    <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-800 dark:text-slate-200">
                      {chunk.text}
                    </pre>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
