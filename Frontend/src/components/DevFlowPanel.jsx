import { useEffect, useState } from "react";
import { clearFlowLogs, subscribeFlowLogs } from "../utils/axios.jsx";

export default function DevFlowPanel({
  activeThreadId,
  mongoMessageCount,
  memoryStats,
  filesCount,
  open,
  onToggle,
}) {
  const [logs, setLogs] = useState([]);
  const [selectedId, setSelectedId] = useState(null);

  useEffect(() => subscribeFlowLogs(setLogs), []);

  const selectedLog = logs.find((l) => l.id === selectedId) || logs[0] || null;
  const totalCheckpoint = memoryStats?.total_messages ?? mongoMessageCount;
  const summarizedCount = memoryStats?.summarized_count ?? 0;
  const activeWindow = memoryStats?.active_window_count ?? Math.min(totalCheckpoint, 10);
  const threshold = memoryStats?.summary_threshold ?? 10;
  const summaryText = memoryStats?.summary || "";

  return (
    <section className="shrink-0 border-t border-slate-200 bg-slate-900 text-slate-100">
      {/* Compact Always-Visible Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-300">
            DEV FLOW
          </span>
          <span className="text-slate-400">
            Thread: <code className="text-slate-200">{activeThreadId.slice(0, 8)}…</code>
          </span>
          <span className="text-slate-500">|</span>
          <span className="text-slate-300">
            MongoDB msgs: <strong>{mongoMessageCount}</strong>
          </span>
          <span className="text-slate-300">
            Checkpoint msgs: <strong>{totalCheckpoint}</strong>
          </span>
          <span className="text-slate-300">
            Active window: <strong>{activeWindow}/{threshold}</strong>
          </span>
          <span
            className={`rounded px-1.5 py-0.5 font-medium ${
              summarizedCount > 0
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-slate-800 text-slate-400"
            }`}
          >
            Summarized: {summarizedCount}
          </span>
          {logs[0] && (
            <span className="hidden text-slate-400 md:inline">
              • Last: <code className="text-sky-300">{logs[0].method} {logs[0].url}</code> ({logs[0].status}, {logs[0].durationMs}ms)
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {open && logs.length > 0 && (
            <button
              type="button"
              onClick={clearFlowLogs}
              className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onToggle}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
          >
            {open ? "Collapse" : "Inspect Flow"}
          </button>
        </div>
      </div>

      {/* Expanded Inspector */}
      {open && (
        <div className="grid max-h-60 grid-cols-1 gap-3 border-t border-slate-800 bg-slate-950 p-3 text-xs lg:grid-cols-12">
          {/* API Call Timeline */}
          <div className="overflow-y-auto pr-1 lg:col-span-7">
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              API &amp; Execution Flow ({logs.length})
            </p>
            {logs.length === 0 ? (
              <p className="text-[11px] text-slate-500">No API requests recorded yet.</p>
            ) : (
              <ul className="space-y-1">
                {logs.map((log) => (
                  <li key={log.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(log.id)}
                      className={`flex w-full items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition cursor-pointer ${
                        selectedLog?.id === log.id
                          ? "border-sky-500/50 bg-slate-900"
                          : "border-slate-800/80 bg-slate-900/50 hover:border-slate-700"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              log.ok ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"
                            }`}
                          >
                            {log.method} {log.status}
                          </span>
                          <span className="truncate font-mono text-[11px] text-slate-200">
                            {log.url}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-slate-400">
                          {log.summary}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">
                        {log.durationMs}ms
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Storage & Memory Summary Inspector */}
          <div className="overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 lg:col-span-5">
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Where Data Is Stored &amp; Memory State
            </p>
            <ul className="space-y-1 text-[11px] text-slate-300">
              <li>
                <span className="text-slate-400">Threads &amp; Messages:</span>{" "}
                MongoDB (<code>ChatGun</code>) — {mongoMessageCount} msgs in active thread
              </li>
              <li>
                <span className="text-slate-400">Short-Term Memory:</span>{" "}
                SQLite (<code>chatgun_checkpoints.sqlite</code>) — {totalCheckpoint} total,{" "}
                {activeWindow} recent, {summarizedCount} summarized (triggers &gt;{threshold})
              </li>
              <li>
                <span className="text-slate-400">Generated Files ({filesCount}):</span>{" "}
                Cloudinary + links in MongoDB (<code>generatedfiles</code>)
              </li>
            </ul>

            {summaryText && (
              <div className="mt-2 rounded border border-emerald-500/30 bg-emerald-950/30 p-2">
                <p className="text-[10px] font-semibold uppercase text-emerald-300">
                  Active Short-Term Summary
                </p>
                <p className="mt-0.5 whitespace-pre-wrap text-[11px] text-emerald-100">
                  {summaryText}
                </p>
              </div>
            )}

            {selectedLog?.details && (
              <div className="mt-2">
                <p className="text-[10px] font-semibold uppercase text-slate-400">
                  Selected Call Trace ({selectedLog.timestamp})
                </p>
                <pre className="mt-0.5 max-h-24 overflow-auto rounded bg-slate-950 p-1.5 font-mono text-[10px] text-sky-200">
                  {JSON.stringify(selectedLog.details, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
