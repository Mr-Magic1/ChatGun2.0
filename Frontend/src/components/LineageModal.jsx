import { useEffect } from "react";
import { getFileBadge } from "../utils/fileHelpers.js";
import { BrainIcon, BranchIcon, ChatIcon, CloseIcon, DocIcon } from "./Icons.jsx";

function LineageConnector() {
  return (
    <div className="flex justify-center py-1" aria-hidden="true">
      <div className="h-4 w-px bg-slate-300 dark:bg-slate-600" />
    </div>
  );
}

export default function LineageModal({
  file,
  onClose,
  onJumpToMessage,
  onOpenSourceFile,
  onOpenMemory,
}) {
  useEffect(() => {
    if (!file) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [file, onClose]);

  if (!file) return null;

  const badge = getFileBadge(file.file_type);
  const lineage = file.lineage || null;
  const displayName = file.display_name || file.filename;
  const queries = lineage?.queries_used || [];
  const ragSources = lineage?.rag_sources_used || [];
  const memories = lineage?.memories_used || [];

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Lineage for ${displayName}`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2">
            <BranchIcon className="h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                Artifact Lineage
              </h2>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {displayName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lineage modal"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {!lineage ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-center text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300">
              <DocIcon className="mx-auto mb-2 h-6 w-6 text-slate-400" />
              <p className="font-semibold text-slate-800 dark:text-slate-100">
                {file.source === "uploaded"
                  ? "Uploaded directly by user"
                  : "No lineage metadata recorded"}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {file.source === "uploaded"
                  ? `Indexed into Hybrid RAG (${file.rag_chunks || 0} chunk${file.rag_chunks === 1 ? "" : "s"}${
                      file.rag_tables?.length ? `, ${file.rag_tables.length} DuckDB table(s)` : ""
                    }).`
                  : "Artifacts created before Phase 4.3 do not have stored provenance records."}
              </p>
            </div>
          ) : (
            <div>
              {/* 1. Origin Prompt / Message */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <ChatIcon className="h-3.5 w-3.5" />
                    Source Chat Prompt
                  </span>
                  {lineage.thread_id && onJumpToMessage && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onJumpToMessage(lineage.thread_id, lineage.message_id);
                      }}
                      className="rounded-md bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                    >
                      Jump to Message
                    </button>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-slate-800 dark:text-slate-100">
                  {lineage.prompt_summary || "(prompt not recorded)"}
                </p>
                <p className="mt-1 font-mono text-[10px] text-slate-400">
                  thread: {lineage.thread_id || "—"}
                  {lineage.db_profile_id ? ` · db: ${lineage.db_profile_id}` : ""}
                </p>
              </div>

              {/* 2. DB Queries */}
              {queries.length > 0 && (
                <>
                  <LineageConnector />
                  <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3.5 dark:border-sky-500/30 dark:bg-sky-500/10">
                    <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-sky-800 dark:text-sky-300">
                      Database Snapshots ({queries.length})
                    </p>
                    <div className="space-y-2">
                      {queries.map((q, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-sky-200/80 bg-white p-2.5 text-xs dark:border-sky-500/30 dark:bg-slate-900"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-sky-800 dark:text-sky-300">
                              {q.title || q.tool_name}
                            </span>
                            <span className="text-[10px] text-slate-500">
                              {q.profile_id || lineage.db_profile_id} · {q.row_count ?? 0} row(s)
                            </span>
                          </div>
                          {q.arguments && Object.keys(q.arguments).length > 0 && (
                            <pre className="mt-1.5 max-h-24 overflow-auto rounded bg-slate-950 p-2 font-mono text-[10px] text-slate-200">
                              {JSON.stringify(q.arguments, null, 2)}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* 3. Input RAG Sources */}
              {ragSources.length > 0 && (
                <>
                  <LineageConnector />
                  <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 dark:border-amber-500/30 dark:bg-amber-500/10">
                    <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                      Input Documents &amp; Citations ({ragSources.length})
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {ragSources.map((src, idx) => (
                        <button
                          key={`${src.file_id}-${src.page ?? idx}`}
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenSourceFile?.(src);
                          }}
                          className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 transition hover:bg-amber-100 dark:border-amber-500/40 dark:bg-slate-900 dark:text-amber-200 cursor-pointer"
                        >
                          {src.filename}
                          {src.line_start != null && src.line_end != null
                            ? `, lines ${src.line_start}-${src.line_end}`
                            : src.page
                              ? `, p. ${src.page}`
                              : ""}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* 4. Memories Used */}
              {memories.length > 0 && (
                <>
                  <LineageConnector />
                  <div className="rounded-xl border border-violet-200 bg-violet-50/60 p-3.5 dark:border-violet-500/30 dark:bg-violet-500/10">
                    <p className="mb-2 inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-violet-800 dark:text-violet-300">
                      <BrainIcon className="h-3.5 w-3.5" />
                      Memories Applied ({memories.length})
                    </p>
                    <div className="space-y-1.5">
                      {memories.map((m, idx) => (
                        <button
                          key={m.memory_id || idx}
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenMemory?.(m.memory_id);
                          }}
                          className="block w-full rounded-lg border border-violet-200/80 bg-white px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-violet-50 dark:border-violet-500/30 dark:bg-slate-900 dark:text-slate-200 cursor-pointer"
                        >
                          <span className="mr-1.5 rounded bg-violet-100 px-1 py-0.5 text-[9px] font-semibold uppercase text-violet-700 dark:bg-violet-500/20 dark:text-violet-300">
                            {m.type || "semantic"}
                          </span>
                          {m.content}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* 5. Output Artifact */}
              <LineageConnector />
              <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 dark:border-emerald-500/30 dark:bg-emerald-500/10">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-bold ${badge.classes}`}>
                    {badge.label}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {displayName}
                    </p>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      Generated {lineage.generated_at ? new Date(lineage.generated_at).toLocaleString() : ""}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 rounded bg-emerald-200/70 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-900 dark:bg-emerald-500/30 dark:text-emerald-200">
                  Output
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
