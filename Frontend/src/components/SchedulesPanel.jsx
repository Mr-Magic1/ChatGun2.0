import { useEffect, useState } from "react";
import { PlusIcon, RefreshIcon, TrashIcon } from "./Icons.jsx";
import ConfirmAction from "./ui/ConfirmAction.jsx";
import { useToast } from "../hooks/useToast.js";
import {
  createSchedule,
  deleteSchedule,
  fetchSchedules,
  getErrorMessage,
  runScheduleNow,
  updateSchedule,
} from "../utils/axios.jsx";

const PRESETS = [
  { id: "hourly", label: "Hourly", cron: "0 * * * *" },
  { id: "daily", label: "Daily (09:00)", cron: "0 9 * * *" },
  { id: "weekly", label: "Weekly (Mon 09:00)", cron: "0 9 * * 1" },
  { id: "monthly", label: "Monthly (1st 09:00)", cron: "0 9 1 * *" },
  { id: "custom", label: "Custom Cron", cron: "" },
];

const EMPTY_FORM = {
  title: "",
  description: "",
  kind: "prompt",
  playbook_id: "",
  prompt_template: "",
  variables: {},
  db_profile_id: "local",
  preset: "weekly",
  cron_expression: "0 9 * * 1",
  enabled: true,
};

function statusStyle(status) {
  if (status === "success") return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300";
  if (status === "paused_hitl") return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300";
  if (status === "failed") return "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300";
  if (status === "running") return "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300";
  return "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";
}

export default function SchedulesPanel({ playbooks = [], dbProfiles = [], onOpenThread, onFailureCountChange }) {
  const { toast } = useToast();
  const [schedules, setSchedules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [runningMap, setRunningMap] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    fetchSchedules()
      .then((list) => {
        if (cancelled) return;
        setSchedules(list);
        onFailureCountChange?.(list.filter((s) => s.last_status === "failed").length);
      })
      .catch((err) => {
        if (!cancelled) toast(getErrorMessage(err, "Could not load schedules."), { tone: "error" });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const syncList = (next) => {
    setSchedules(next);
    onFailureCountChange?.(next.filter((s) => s.last_status === "failed").length);
  };

  const selectedPlaybook = playbooks.find((p) => p.playbook_id === form.playbook_id) || null;
  const failedItems = schedules.filter((s) => s.last_status === "failed");

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const created = await createSchedule({
        title: form.title.trim(),
        description: form.description.trim(),
        kind: form.kind,
        playbook_id: form.kind === "playbook" ? form.playbook_id : null,
        variables: form.kind === "playbook" ? form.variables : {},
        prompt_template: form.kind === "prompt" ? form.prompt_template.trim() : "",
        db_profile_id: form.db_profile_id || "local",
        preset: form.preset,
        cron_expression: form.preset === "custom" ? form.cron_expression.trim() : PRESETS.find((p) => p.id === form.preset)?.cron || form.cron_expression,
        enabled: form.enabled,
      });
      syncList([created, ...schedules]);
      setForm(EMPTY_FORM);
      setShowForm(false);
      toast("Schedule created.", { tone: "success" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not create schedule."), { tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item) => {
    try {
      const updated = await updateSchedule(item.schedule_id, { enabled: !item.enabled });
      syncList(schedules.map((s) => (s.schedule_id === updated.schedule_id ? updated : s)));
      toast(updated.enabled ? "Schedule resumed." : "Schedule paused.", { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not update schedule."), { tone: "error" });
    }
  };

  const handleRunNow = async (item) => {
    setRunningMap((prev) => ({ ...prev, [item.schedule_id]: true }));
    try {
      const updated = await runScheduleNow(item.schedule_id);
      syncList(schedules.map((s) => (s.schedule_id === updated.schedule_id ? updated : s)));
      toast(
        updated.last_status === "paused_hitl"
          ? `Brief finished — ${updated.last_pending_approvals_count} approval(s) queued in Inbox.`
          : updated.last_status === "failed"
            ? `Schedule failed: ${updated.last_error}`
            : "Scheduled brief completed.",
        { tone: updated.last_status === "failed" ? "error" : updated.last_status === "paused_hitl" ? "warning" : "success" }
      );
    } catch (err) {
      toast(getErrorMessage(err, "Could not run schedule."), { tone: "error" });
    } finally {
      setRunningMap((prev) => ({ ...prev, [item.schedule_id]: false }));
    }
  };

  const handleDelete = async (scheduleId) => {
    try {
      await deleteSchedule(scheduleId);
      syncList(schedules.filter((s) => s.schedule_id !== scheduleId));
      setConfirmDeleteId(null);
      toast("Schedule deleted.", { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not delete schedule."), { tone: "error" });
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Scheduled Autonomous Briefs
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Runs read-only gathering &amp; report generation in dedicated threads; any proposed writes queue safely in Approvals Inbox.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
        >
          <PlusIcon className="h-3.5 w-3.5" />
          {showForm ? "Close Form" : "New Schedule"}
        </button>
      </div>

      {failedItems.length > 0 && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200">
          <strong>{failedItems.length} schedule failure alert(s):</strong>{" "}
          {failedItems.map((f) => f.title).join(", ")}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleCreate} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Title</label>
              <input
                required
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="Monday Atlas Health PDF"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Source</label>
              <div className="flex gap-1.5">
                {["prompt", "playbook"].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, kind: k, playbook_id: k === "playbook" ? playbooks[0]?.playbook_id || "" : "" }))}
                    className={`flex-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium capitalize cursor-pointer ${
                      form.kind === k
                        ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                        : "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {form.kind === "playbook" ? (
            <div className="space-y-2.5">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Playbook</label>
                <select
                  required
                  value={form.playbook_id}
                  onChange={(e) => {
                    const pb = playbooks.find((p) => p.playbook_id === e.target.value);
                    const initVars = {};
                    for (const fld of pb?.input_schema || []) initVars[fld.name] = fld.default_value || "";
                    setForm((f) => ({
                      ...f,
                      playbook_id: e.target.value,
                      variables: initVars,
                      db_profile_id: pb?.default_db_profile_id || f.db_profile_id,
                    }));
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="">Select a playbook...</option>
                  {playbooks.map((pb) => (
                    <option key={pb.playbook_id} value={pb.playbook_id}>{pb.title}</option>
                  ))}
                </select>
              </div>
              {selectedPlaybook?.input_schema?.length > 0 && (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {selectedPlaybook.input_schema.map((fld) => (
                    <div key={fld.name} className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-600 dark:text-slate-300">{fld.label}</label>
                      <input
                        type={fld.type === "number" ? "number" : fld.type === "date" ? "date" : "text"}
                        required={fld.required}
                        value={form.variables[fld.name] ?? ""}
                        onChange={(e) => setForm((f) => ({ ...f, variables: { ...f.variables, [fld.name]: e.target.value } }))}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Prompt</label>
              <textarea
                required
                rows={3}
                value={form.prompt_template}
                onChange={(e) => setForm((f) => ({ ...f, prompt_template: e.target.value }))}
                placeholder="Check MongoDB alerts and slow queries from the last 7 days and generate a PDF health summary."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setForm((f) => ({ ...f, preset: p.id, cron_expression: p.cron || f.cron_expression }))}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                  form.preset === p.id
                    ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                    : "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Cron Expression (5-field)</label>
              <input
                value={form.cron_expression}
                disabled={form.preset !== "custom"}
                onChange={(e) => setForm((f) => ({ ...f, cron_expression: e.target.value }))}
                placeholder="0 9 * * 1"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">DB Profile</label>
              <select
                value={form.db_profile_id}
                onChange={(e) => setForm((f) => ({ ...f, db_profile_id: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="local">Local MongoDB</option>
                {dbProfiles
                  .filter((p) => p.profile_id && p.profile_id !== "local")
                  .map((p) => (
                    <option key={p.profile_id} value={p.profile_id}>{p.label || p.profile_id}</option>
                  ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
            >
              {saving ? "Saving..." : "Save Schedule"}
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="text-xs text-slate-400">Loading schedules...</p>
      ) : schedules.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
          No schedules configured yet. Click <strong>New Schedule</strong> to automate a recurring brief or Playbook.
        </div>
      ) : (
        <div className="space-y-3">
          {schedules.map((s) => {
            const busy = Boolean(runningMap[s.schedule_id] || s.is_running);
            return (
              <div key={s.schedule_id} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{s.title}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${statusStyle(s.last_status)}`}>
                        {s.last_status === "paused_hitl" ? `HITL (${s.last_pending_approvals_count})` : s.last_status}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {s.preset} · {s.cron_expression}
                      </span>
                      {!s.enabled && (
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                          PAUSED
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Next run: {s.enabled && s.next_run_at ? new Date(s.next_run_at).toLocaleString() : "Paused"}</span>
                      <span>Last run: {s.last_run_at ? new Date(s.last_run_at).toLocaleString() : "Never"}</span>
                      <span>Kind: {s.kind}</span>
                    </div>
                    {s.last_error && (
                      <p className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200">
                        Last error ({s.failure_count}x): {s.last_error}
                      </p>
                    )}
                    {s.last_summary && !s.last_error && (
                      <p className="line-clamp-2 text-xs text-slate-600 dark:text-slate-300">{s.last_summary}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRunNow(s)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                    >
                      <RefreshIcon className={`h-3 w-3 ${busy ? "animate-spin" : ""}`} />
                      {busy ? "Running..." : "Run Now"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggle(s)}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      {s.enabled ? "Pause" : "Resume"}
                    </button>
                    {s.last_thread_id && onOpenThread && (
                      <button
                        type="button"
                        onClick={() => onOpenThread(s.last_thread_id)}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        Open Thread
                      </button>
                    )}
                    {confirmDeleteId === s.schedule_id ? (
                      <ConfirmAction
                        label="Delete?"
                        confirmLabel="Delete"
                        onConfirm={() => handleDelete(s.schedule_id)}
                        onCancel={() => setConfirmDeleteId(null)}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(s.schedule_id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-500/40 dark:text-rose-300 cursor-pointer"
                      >
                        <TrashIcon className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
