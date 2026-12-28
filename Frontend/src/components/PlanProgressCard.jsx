const STATUS_STYLES = {
  pending: "border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400",
  running: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-200",
  completed: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300",
  failed: "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
  waiting_hitl: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200",
};

const DOT_STYLES = {
  pending: "bg-slate-300 dark:bg-slate-600",
  running: "animate-pulse bg-sky-500",
  completed: "bg-emerald-500",
  failed: "bg-rose-500",
  waiting_hitl: "animate-pulse bg-amber-500",
};

export default function PlanProgressCard({ steps = [], paused = false, busy = false, onResume }) {
  if (!steps?.length) return null;

  const doneCount = steps.filter((s) => s.status === "completed").length;

  return (
    <div className="mb-3 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
            Execution Plan
          </span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {doneCount}/{steps.length} done
          </span>
          {paused && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              Paused for HITL
            </span>
          )}
        </div>
        {paused && onResume && (
          <button
            type="button"
            disabled={busy}
            onClick={onResume}
            className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
          >
            {busy ? "Resuming..." : "Resume Plan"}
          </button>
        )}
      </div>

      <ol className="space-y-1.5">
        {steps.map((step) => {
          const status = step.status || "pending";
          return (
            <li
              key={step.id}
              className={`rounded-lg border px-2.5 py-1.5 text-xs transition ${
                STATUS_STYLES[status] || STATUS_STYLES.pending
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-full ${DOT_STYLES[status] || DOT_STYLES.pending}`} />
                <span className="font-mono text-[10px] font-semibold uppercase opacity-75">
                  {step.id}
                </span>
                <span className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase dark:bg-white/10">
                  {step.tool}
                </span>
                <span className="min-w-0 flex-1 font-medium">{step.goal}</span>
                <span className="shrink-0 text-[10px] font-semibold uppercase opacity-75">
                  {status.replace("_", " ")}
                </span>
              </div>
              {step.summary && (
                <p className="mt-1 line-clamp-2 pl-4 text-[11px] opacity-85">{step.summary}</p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
