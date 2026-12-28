import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  clearFlowLogs,
  fetchTraceRollup,
  fetchTraces,
  subscribeFlowLogs,
} from "../utils/axios.jsx";
import { CheckIcon, CopyIcon, RefreshIcon } from "./Icons.jsx";

function spanColor(node, hasError) {
  if (hasError) return "bg-rose-500";
  const n = String(node || "").toLowerCase();
  if (n.includes("ltm")) return "bg-emerald-500";
  if (n.includes("retrieve")) return "bg-amber-500";
  if (n.includes("database") || n.startsWith("mcp:")) return "bg-violet-500";
  if (n.includes("planner") || n.includes("router") || n.includes("verifier")) return "bg-sky-500";
  if (n.includes("synth") || n.includes("chat")) return "bg-cyan-500";
  return "bg-slate-400";
}

export default function DevFlowPanel({
  activeThreadId,
  mongoMessageCount,
  memoryStats,
  filesCount,
  latestTrace = null,
  open,
  onToggle,
}) {
  const [tab, setTab] = useState("waterfall");
  const [logs, setLogs] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [traces, setTraces] = useState([]);
  const [selectedTraceId, setSelectedTraceId] = useState(null);
  const [rollup, setRollup] = useState([]);
  const [copiedTrace, setCopiedTrace] = useState(false);

  useEffect(() => subscribeFlowLogs(setLogs), []);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    Promise.all([
      fetchTraces(25).catch(() => []),
      fetchTraceRollup().catch(() => []),
    ]).then(([tList, mList]) => {
      if (cancelled) return;
      setTraces(tList);
      setRollup(mList);
    });
    return () => {
      cancelled = true;
    };
  }, [open, latestTrace?.trace_id]);

  const refreshTraces = () => {
    Promise.all([
      fetchTraces(25).catch(() => []),
      fetchTraceRollup().catch(() => []),
    ]).then(([tList, mList]) => {
      setTraces(tList);
      setRollup(mList);
    });
  };

  const selectedLog = logs.find((l) => l.id === selectedId) || logs[0] || null;
  const activeTrace =
    (selectedTraceId && traces.find((t) => t.trace_id === selectedTraceId)) ||
    latestTrace ||
    traces[0] ||
    null;

  const totalCheckpoint = memoryStats?.total_messages ?? mongoMessageCount;
  const summarizedCount = memoryStats?.summarized_count ?? 0;
  const activeWindow = memoryStats?.active_window_count ?? Math.min(totalCheckpoint, 12);
  const threshold = memoryStats?.summary_threshold ?? 12;
  const summaryText = memoryStats?.summary || "";
  const totalMs = Math.max(1, Number(activeTrace?.total_duration_ms || 1));

  const handleCopyTrace = async () => {
    if (!activeTrace) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(activeTrace, null, 2));
      setCopiedTrace(true);
      window.setTimeout(() => setCopiedTrace(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <section className="shrink-0 border-t border-slate-700 bg-slate-900 text-slate-100">
      {/* Compact Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-300">
            TRACE INSPECTOR
          </span>
          <span className="text-slate-400">
            Thread: <code className="text-slate-200">{activeThreadId.slice(0, 8)}…</code>
          </span>
          <span className="text-slate-600">|</span>
          <span className="text-slate-300">
            Window: <strong>{activeWindow}/{threshold}</strong>
          </span>
          {activeTrace && (
            <>
              <span className="text-slate-600">|</span>
              <span className="text-sky-300 font-mono">
                {Math.round(activeTrace.total_duration_ms || 0)}ms
              </span>
              <span className="text-emerald-300 font-mono">
                ${Number(activeTrace.estimated_cost_usd || 0).toFixed(5)}
              </span>
              {activeTrace.failing_node && (
                <span className="rounded bg-rose-500/25 px-1.5 py-0.5 font-semibold text-rose-300">
                  ERR: {activeTrace.failing_node}
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {open && (
            <>
              {["waterfall", "cost", "api"].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium capitalize cursor-pointer ${
                    tab === t ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {t === "cost" ? "Cost & Usage" : t === "api" ? "API & Storage" : "Waterfall"}
                </button>
              ))}
              <button
                type="button"
                onClick={refreshTraces}
                title="Refresh traces"
                className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                <RefreshIcon className="h-3 w-3" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onToggle}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
          >
            {open ? "Collapse" : "Inspect Trace"}
          </button>
        </div>
      </div>

      {/* Expanded Drawer */}
      {open && tab === "waterfall" && (
        <div className="grid max-h-72 grid-cols-1 gap-3 overflow-hidden border-t border-slate-800 bg-slate-950 p-3 text-xs lg:grid-cols-12">
          {/* Trace list */}
          <div className="overflow-y-auto pr-1 lg:col-span-3">
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Recent Turns ({traces.length})
            </p>
            {traces.length === 0 && !latestTrace ? (
              <p className="text-[11px] text-slate-500">Send a message to capture a trace.</p>
            ) : (
              <ul className="space-y-1">
                {traces.map((tr) => (
                  <li key={tr.trace_id}>
                    <button
                      type="button"
                      onClick={() => setSelectedTraceId(tr.trace_id)}
                      className={`w-full rounded-lg border px-2 py-1.5 text-left transition cursor-pointer ${
                        activeTrace?.trace_id === tr.trace_id
                          ? "border-sky-500/50 bg-slate-900"
                          : "border-slate-800 bg-slate-900/40 hover:border-slate-700"
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px]">
                        <span className={`font-semibold uppercase ${tr.failing_node ? "text-rose-400" : "text-sky-300"}`}>
                          {tr.route || "turn"}
                        </span>
                        <span className="font-mono text-slate-400">
                          {Math.round(tr.total_duration_ms || 0)}ms
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] text-slate-500">
                        <span>{(tr.input_tokens || 0) + (tr.output_tokens || 0)} tok</span>
                        <span>${Number(tr.estimated_cost_usd || 0).toFixed(5)}</span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Waterfall bars */}
          <div className="overflow-y-auto lg:col-span-6">
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Execution Waterfall {activeTrace?.model ? `· ${activeTrace.model}` : ""}
              </p>
              {activeTrace && (
                <button
                  type="button"
                  onClick={handleCopyTrace}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  {copiedTrace ? <CheckIcon className="h-3 w-3 text-emerald-400" /> : <CopyIcon className="h-3 w-3" />}
                  {copiedTrace ? "Copied" : "Copy JSON"}
                </button>
              )}
            </div>

            {activeTrace?.failing_node && (
              <div className="mb-2 rounded-lg border border-rose-500/40 bg-rose-950/50 px-2.5 py-1.5 text-[11px] text-rose-200">
                <strong>Failing node: {activeTrace.failing_node}</strong> — {activeTrace.error}
              </div>
            )}

            {!activeTrace?.spans?.length ? (
              <p className="text-[11px] text-slate-500">No spans captured for this trace.</p>
            ) : (
              <div className="space-y-1.5">
                {activeTrace.spans.map((sp, idx) => {
                  const leftPct = Math.min(95, (Number(sp.offset_ms || 0) / totalMs) * 100);
                  const widthPct = Math.max(2, Math.min(100 - leftPct, (Number(sp.duration_ms || 0) / totalMs) * 100));
                  return (
                    <div key={`${sp.node}-${idx}`} className="grid grid-cols-12 items-center gap-2 text-[10px]">
                      <div className="col-span-4 truncate font-mono text-slate-300" title={sp.node}>
                        {sp.node}
                        {sp.cache_hit && <span className="ml-1 text-emerald-400">[cache]</span>}
                      </div>
                      <div className="col-span-6 h-3.5 overflow-hidden rounded bg-slate-800/80 relative">
                        <div
                          className={`absolute top-0 bottom-0 rounded ${spanColor(sp.node, sp.error)}`}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          title={`${sp.node}: ${sp.duration_ms}ms`}
                        />
                      </div>
                      <div className="col-span-2 text-right font-mono text-slate-400">
                        {Math.round(sp.duration_ms || 0)}ms
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* RAG scores / tool I/O preview */}
          <div className="overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/70 p-2 lg:col-span-3">
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              RAG Scores &amp; Tool I/O
            </p>
            {activeTrace?.rag_scores?.length > 0 ? (
              <ul className="space-y-1 text-[10px] text-slate-300">
                {activeTrace.rag_scores.map((r, i) => (
                  <li key={i} className="rounded border border-slate-800 bg-slate-950/60 p-1.5 font-mono">
                    <div className="truncate text-amber-300">{r.file} {r.page ? `p.${r.page}` : ""}</div>
                    <div className="text-slate-400">
                      vec:{r.vector_score ?? 0} bm25:{r.bm25_score ?? 0} rrf:{r.rrf_score ?? 0}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <pre className="max-h-48 overflow-auto font-mono text-[10px] text-sky-200">
                {activeTrace
                  ? JSON.stringify(
                      activeTrace.spans?.filter((s) => s.tool_io).map((s) => ({ node: s.node, io: s.tool_io })) || [],
                      null,
                      2
                    )
                  : "—"}
              </pre>
            )}
          </div>
        </div>
      )}

      {open && tab === "cost" && (
        <div className="grid max-h-72 grid-cols-1 gap-3 border-t border-slate-800 bg-slate-950 p-3 text-xs lg:grid-cols-12">
          <div className="grid grid-cols-2 gap-2 lg:col-span-5">
            <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5">
              <p className="text-[10px] uppercase text-slate-400">Input Tokens</p>
              <p className="mt-1 font-mono text-base font-semibold text-white">
                {activeTrace?.input_tokens ?? 0}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5">
              <p className="text-[10px] uppercase text-slate-400">Output Tokens</p>
              <p className="mt-1 font-mono text-base font-semibold text-white">
                {activeTrace?.output_tokens ?? 0}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5">
              <p className="text-[10px] uppercase text-slate-400">Est. Turn Cost</p>
              <p className="mt-1 font-mono text-base font-semibold text-emerald-300">
                ${Number(activeTrace?.estimated_cost_usd || 0).toFixed(6)}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5">
              <p className="text-[10px] uppercase text-slate-400">Total Latency</p>
              <p className="mt-1 font-mono text-base font-semibold text-sky-300">
                {Math.round(activeTrace?.total_duration_ms || 0)} ms
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5 lg:col-span-7">
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Monthly Usage Rollup (Est. Cost USD)
            </p>
            {rollup.length === 0 ? (
              <p className="py-8 text-center text-[11px] text-slate-500">
                No persisted usage traces yet.
              </p>
            ) : (
              <div className="h-40 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rollup}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                    <XAxis dataKey="month" tick={{ fontSize: 10, fill: "#94a3b8" }} />
                    <YAxis tick={{ fontSize: 10, fill: "#94a3b8" }} />
                    <Tooltip
                      contentStyle={{ background: "#0f172a", border: "1px solid #334155", fontSize: "11px" }}
                    />
                    <Bar dataKey="estimated_cost_usd" name="Est. USD" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>
      )}

      {open && tab === "api" && (
        <div className="grid max-h-60 grid-cols-1 gap-3 border-t border-slate-800 bg-slate-950 p-3 text-xs lg:grid-cols-12">
          <div className="overflow-y-auto pr-1 lg:col-span-7">
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                API Flow ({logs.length})
              </p>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={clearFlowLogs}
                  className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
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
                          <span className="truncate font-mono text-[11px] text-slate-200">{log.url}</span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-slate-400">{log.summary}</p>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">{log.durationMs}ms</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 lg:col-span-5">
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Storage &amp; Memory State
            </p>
            <ul className="space-y-1 text-[11px] text-slate-300">
              <li>
                <span className="text-slate-400">Threads &amp; Messages:</span> MongoDB (<code>ChatGun</code>) — {mongoMessageCount} msgs
              </li>
              <li>
                <span className="text-slate-400">Short-Term Memory:</span> SQLite — {totalCheckpoint} total, {activeWindow} recent, {summarizedCount} summarized (&gt;{threshold})
              </li>
              <li>
                <span className="text-slate-400">Files ({filesCount}):</span> Cloudinary / local_disk + MongoDB
              </li>
            </ul>
            {summaryText && (
              <div className="mt-2 rounded border border-emerald-500/30 bg-emerald-950/30 p-2">
                <p className="text-[10px] font-semibold uppercase text-emerald-300">Active Summary</p>
                <p className="mt-0.5 whitespace-pre-wrap text-[11px] text-emerald-100">{summaryText}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
