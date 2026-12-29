import { useEffect, useMemo, useRef, useState } from "react";
import MarkdownRenderer from "../components/MarkdownRenderer.jsx";
import PlanProgressCard from "../components/PlanProgressCard.jsx";
import SchedulesPanel from "../components/SchedulesPanel.jsx";
import { PlaybookIcon, PlusIcon, StopIcon, TrashIcon } from "../components/Icons.jsx";
import ConfirmAction from "../components/ui/ConfirmAction.jsx";
import { useToast } from "../hooks/useToast.js";
import {
  createPlaybook,
  deletePlaybook,
  fetchPlaybooks,
  getErrorMessage,
  startPlaybookRun,
  streamChatMessage,
  updatePlaybook,
  updatePlaybookRun,
} from "../utils/axios.jsx";

const VAR_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
const EMPTY_DRAFT = {
  title: "",
  description: "",
  prompt_template: "",
  required_mcps: "",
  default_db_profile_id: "local",
  pinned: false,
};

function detectVars(template = "") {
  const seen = new Set();
  const list = [];
  for (const m of String(template).matchAll(VAR_RE)) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      list.push(m[1]);
    }
  }
  return list;
}

function statusBadge(status) {
  if (status === "completed") return "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/40";
  if (status === "paused") return "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/40";
  if (status === "failed") return "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/40";
  return "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/40";
}

export default function PlaybooksPage({ dbProfiles = [], focusPlaybookId = null, onClearFocus, onOpenThread }) {
  const { toast } = useToast();
  const [playbooks, setPlaybooks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [section, setSection] = useState("playbooks");
  const [scheduleFailures, setScheduleFailures] = useState(0);
  const [tab, setTab] = useState("run");

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const [formValues, setFormValues] = useState({});
  const [runProfileId, setRunProfileId] = useState("local");
  const [running, setRunning] = useState(false);
  const [runOutput, setRunOutput] = useState("");
  const [runSteps, setRunSteps] = useState([]);
  const [runPaused, setRunPaused] = useState(false);
  const [activeRunThreadId, setActiveRunThreadId] = useState(null);
  const abortRef = useRef(null);

  const applySelectionState = (pb) => {
    const init = {};
    for (const f of pb?.input_schema || []) {
      init[f.name] = f.default_value || "";
    }
    setFormValues(init);
    setRunProfileId(pb?.default_db_profile_id || "local");
    setRunOutput("");
    setRunSteps([]);
    setRunPaused(false);
    setActiveRunThreadId(null);
  };

  useEffect(() => {
    let cancelled = false;
    fetchPlaybooks()
      .then((items) => {
        if (cancelled) return;
        setPlaybooks(items);
        const target =
          (focusPlaybookId && items.find((p) => p.playbook_id === focusPlaybookId)) ||
          items[0] ||
          null;
        if (focusPlaybookId && target?.playbook_id === focusPlaybookId) {
          onClearFocus?.();
        }
        if (target) {
          setSelectedId(target.playbook_id);
          applySelectionState(target);
        }
        setError("");
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Could not load playbooks."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [focusPlaybookId]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = useMemo(
    () => playbooks.find((p) => p.playbook_id === selectedId) || null,
    [playbooks, selectedId]
  );

  const selectPlaybook = (pb) => {
    setEditing(false);
    setSelectedId(pb.playbook_id);
    applySelectionState(pb);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return playbooks;
    return playbooks.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.description || "").toLowerCase().includes(q) ||
        (p.prompt_template || "").toLowerCase().includes(q)
    );
  }, [playbooks, search]);

  const detectedDraftVars = useMemo(() => detectVars(draft.prompt_template), [draft.prompt_template]);

  const openCreate = () => {
    setDraft(EMPTY_DRAFT);
    setEditing("create");
  };

  const openEdit = (pb) => {
    setDraft({
      title: pb.title || "",
      description: pb.description || "",
      prompt_template: pb.prompt_template || "",
      required_mcps: (pb.required_mcps || []).join(", "),
      default_db_profile_id: pb.default_db_profile_id || "local",
      pinned: Boolean(pb.pinned),
    });
    setEditing("edit");
  };

  const handleSaveDraft = async (e) => {
    e.preventDefault();
    if (!draft.title.trim() || !draft.prompt_template.trim()) {
      toast("Title and prompt template are required.", { tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: draft.title.trim(),
        description: draft.description.trim(),
        prompt_template: draft.prompt_template.trim(),
        required_mcps: draft.required_mcps
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
        default_db_profile_id: draft.default_db_profile_id || "local",
        pinned: Boolean(draft.pinned),
      };
      if (editing === "edit" && selected) {
        const updated = await updatePlaybook(selected.playbook_id, payload);
        setPlaybooks((prev) => prev.map((p) => (p.playbook_id === updated.playbook_id ? updated : p)));
        toast("Playbook updated.", { tone: "success" });
      } else {
        const created = await createPlaybook(payload);
        setPlaybooks((prev) => [created, ...prev]);
        selectPlaybook(created);
        toast("Playbook created.", { tone: "success" });
      }
      setEditing(false);
    } catch (err) {
      toast(getErrorMessage(err, "Could not save playbook."), { tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (pb) => {
    try {
      const updated = await updatePlaybook(pb.playbook_id, { pinned: !pb.pinned });
      setPlaybooks((prev) =>
        [...prev.map((p) => (p.playbook_id === updated.playbook_id ? updated : p))].sort(
          (a, b) => Number(b.pinned) - Number(a.pinned)
        )
      );
    } catch (err) {
      toast(getErrorMessage(err, "Could not update pin state."), { tone: "error" });
    }
  };

  const handleDelete = async (pbId) => {
    try {
      await deletePlaybook(pbId);
      setPlaybooks((prev) => {
        const next = prev.filter((p) => p.playbook_id !== pbId);
        if (selectedId === pbId) setSelectedId(next[0]?.playbook_id || null);
        return next;
      });
      setConfirmDeleteId(null);
      toast("Playbook deleted.", { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not delete playbook."), { tone: "error" });
    }
  };

  const handleStopRun = () => {
    abortRef.current?.abort();
  };

  const handleRunPlaybook = async (e) => {
    e.preventDefault();
    if (!selected || running) return;
    const threadId = crypto.randomUUID();
    setRunning(true);
    setRunOutput("");
    setRunSteps([]);
    setRunPaused(false);
    setActiveRunThreadId(threadId);
    setTab("run");

    const controller = new AbortController();
    abortRef.current = controller;

    let runId = null;
    try {
      const started = await startPlaybookRun(selected.playbook_id, {
        variables: formValues,
        thread_id: threadId,
      });
      runId = started.run?.run_id;
      setPlaybooks((prev) =>
        prev.map((p) => (p.playbook_id === selected.playbook_id ? started.playbook : p))
      );

      const data = await streamChatMessage(started.rendered_prompt, threadId, {
        dbProfileId: runProfileId || "local",
        signal: controller.signal,
        onPlanEvent: (eventName, evtData) => {
          if (eventName === "plan_created") {
            setRunSteps(evtData.steps || []);
            return;
          }
          setRunSteps((prev) => {
            const next = [...prev];
            const idx = next.findIndex((s) => s.id === evtData.step_id);
            if (idx !== -1) {
              if (eventName === "step_started") next[idx] = { ...next[idx], status: "running" };
              else if (eventName === "step_completed") next[idx] = { ...next[idx], status: "completed", summary: evtData.summary || "" };
              else if (eventName === "step_failed") next[idx] = { ...next[idx], status: "failed", summary: evtData.error || "Failed" };
              else if (eventName === "step_waiting_hitl") {
                next[idx] = { ...next[idx], status: "waiting_hitl", summary: evtData.message || "" };
                setRunPaused(true);
              }
            }
            return next;
          });
        },
        onToken: (chunk) => {
          setRunOutput((prev) => prev + chunk);
        },
      });

      if (data?.aborted) {
        if (runId) {
          const updated = await updatePlaybookRun(selected.playbook_id, runId, {
            status: "failed",
            summary: "Stopped by user",
          });
          setPlaybooks((prev) => prev.map((p) => (p.playbook_id === updated.playbook_id ? updated : p)));
        }
        return;
      }

      if (data) {
        setRunOutput(data.response || "Done.");
        if (Array.isArray(data.plan) && data.plan.length) setRunSteps(data.plan);
        setRunPaused(Boolean(data.plan_paused));
        if (runId) {
          const status = data.plan_paused ? "paused" : "completed";
          const updated = await updatePlaybookRun(selected.playbook_id, runId, {
            status,
            summary: String(data.response || "").replace(/\s+/g, " ").trim().slice(0, 240),
          });
          setPlaybooks((prev) => prev.map((p) => (p.playbook_id === updated.playbook_id ? updated : p)));
        }
        toast(data.plan_paused ? "Playbook paused for HITL approval." : "Playbook run completed.", {
          tone: data.plan_paused ? "warning" : "success",
        });
      }
    } catch (err) {
      const msg = getErrorMessage(err, "Playbook run failed.");
      setRunOutput((prev) => prev || `Error: ${msg}`);
      if (runId) {
        try {
          const updated = await updatePlaybookRun(selected.playbook_id, runId, {
            status: "failed",
            summary: msg.slice(0, 240),
          });
          setPlaybooks((prev) => prev.map((p) => (p.playbook_id === updated.playbook_id ? updated : p)));
        } catch {
          // ignore status update error
        }
      }
      toast(msg, { tone: "error" });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-50 dark:bg-slate-950">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
            <PlaybookIcon className="h-4 w-4" />
          </span>
          <div>
            <h1 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Playbooks</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Reusable Chat-to-App workflows with parameterized forms, live step cards, and run history.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-slate-800 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setSection("playbooks")}
              className={`rounded-lg px-3 py-1 font-medium cursor-pointer ${section === "playbooks" ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-slate-100" : "text-slate-500"}`}
            >
              Playbooks
            </button>
            <button
              type="button"
              onClick={() => setSection("schedules")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium cursor-pointer ${section === "schedules" ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-slate-100" : "text-slate-500"}`}
            >
              Schedules
              {scheduleFailures > 0 && (
                <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                  {scheduleFailures}
                </span>
              )}
            </button>
          </div>
          {section === "playbooks" && (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              New Playbook
            </button>
          )}
        </div>
      </div>

      {section === "schedules" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <SchedulesPanel
            playbooks={playbooks}
            dbProfiles={dbProfiles}
            onOpenThread={onOpenThread}
            onFailureCountChange={setScheduleFailures}
          />
        </div>
      ) : (
        <>

      {error && (
        <div className="mx-5 mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Left list */}
        <aside className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:w-80 md:border-b-0 md:border-r">
          <div className="border-b border-slate-200 p-3 dark:border-slate-800">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search playbooks..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
            {loading ? (
              <p className="text-xs text-slate-400">Loading playbooks...</p>
            ) : filtered.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                No playbooks yet. Save a completed multi-step turn from chat or click <strong>New Playbook</strong>.
              </div>
            ) : (
              filtered.map((pb) => {
                const active = pb.playbook_id === selectedId && !editing;
                return (
                  <button
                    key={pb.playbook_id}
                    type="button"
                    onClick={() => selectPlaybook(pb)}
                    className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                        : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800/70"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-xs font-semibold">{pb.title}</span>
                      {pb.pinned && (
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${active ? "bg-white/20" : "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"}`}>
                          PIN
                        </span>
                      )}
                    </div>
                    {pb.description && (
                      <p className={`mt-1 line-clamp-2 text-[11px] ${active ? "text-slate-300 dark:text-slate-600" : "text-slate-500 dark:text-slate-400"}`}>
                        {pb.description}
                      </p>
                    )}
                    <div className={`mt-2 flex flex-wrap items-center gap-1.5 text-[10px] ${active ? "text-slate-300 dark:text-slate-600" : "text-slate-400"}`}>
                      <span>{(pb.input_schema || []).length} var(s)</span>
                      <span>·</span>
                      <span>{(pb.run_history || []).length} run(s)</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right studio */}
        <section className="min-h-0 flex-1 overflow-y-auto p-5">
          {editing ? (
            <form onSubmit={handleSaveDraft} className="mx-auto max-w-2xl space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {editing === "edit" ? "Edit Playbook" : "Create Playbook"}
              </h2>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Title</label>
                <input
                  value={draft.title}
                  onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                  placeholder="Weekly MongoDB Sales Digest"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Description</label>
                <input
                  value={draft.description}
                  onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                  placeholder="Summarizes revenue by region and generates a PDF brief."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Prompt Template <span className="text-slate-400">(use {"{{variable_name}}"} placeholders)</span>
                </label>
                <textarea
                  rows={5}
                  value={draft.prompt_template}
                  onChange={(e) => setDraft((d) => ({ ...d, prompt_template: e.target.value }))}
                  placeholder="Analyze {{collection_name}} from {{start_date}} to {{end_date}} and export a PDF summary."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                {detectedDraftVars.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-1">
                    <span className="text-[10px] font-semibold uppercase text-slate-400">Detected inputs:</span>
                    {detectedDraftVars.map((v) => (
                      <span key={v} className="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                        {`{{${v}}}`}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Required MCPs (comma-separated)</label>
                  <input
                    value={draft.required_mcps}
                    onChange={(e) => setDraft((d) => ({ ...d, required_mcps: e.target.value }))}
                    placeholder="mongodb, tools"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Default DB Profile</label>
                  <select
                    value={draft.default_db_profile_id}
                    onChange={(e) => setDraft((d) => ({ ...d, default_db_profile_id: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  >
                    <option value="local">Local MongoDB</option>
                    {dbProfiles
                      .filter((p) => p.profile_id && p.profile_id !== "local")
                      .map((p) => (
                        <option key={p.profile_id} value={p.profile_id}>
                          {p.label || p.profile_id}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={draft.pinned}
                  onChange={(e) => setDraft((d) => ({ ...d, pinned: e.target.checked }))}
                />
                Pin this playbook to the top
              </label>
              <div className="flex items-center gap-2 pt-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                >
                  {saving ? "Saving..." : "Save Playbook"}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : !selected ? (
            <div className="mx-auto max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
              <PlaybookIcon className="mx-auto h-7 w-7 text-slate-400" />
              <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-100">
                Select or create a Playbook
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Turn any completed multi-step workflow into a reusable one-click app with input fields.
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{selected.title}</h2>
                    {(selected.required_mcps || []).map((mcp) => (
                      <span key={mcp} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {mcp}
                      </span>
                    ))}
                  </div>
                  {selected.description && (
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{selected.description}</p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleTogglePin(selected)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {selected.pinned ? "Unpin" : "Pin"}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEdit(selected)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Edit
                  </button>
                  {confirmDeleteId === selected.playbook_id ? (
                    <ConfirmAction
                      label="Delete?"
                      confirmLabel="Delete"
                      onConfirm={() => handleDelete(selected.playbook_id)}
                      onCancel={() => setConfirmDeleteId(null)}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(selected.playbook_id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-500/40 dark:text-rose-300 cursor-pointer"
                    >
                      <TrashIcon className="h-3 w-3" />
                      Delete
                    </button>
                  )}
                </div>
              </div>

              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-slate-800 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => setTab("run")}
                  className={`rounded-lg px-3 py-1 font-medium cursor-pointer ${tab === "run" ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-800 dark:text-slate-100" : "text-slate-500"}`}
                >
                  Run Playbook
                </button>
                <button
                  type="button"
                  onClick={() => setTab("history")}
                  className={`rounded-lg px-3 py-1 font-medium cursor-pointer ${tab === "history" ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-800 dark:text-slate-100" : "text-slate-500"}`}
                >
                  Run History ({(selected.run_history || []).length})
                </button>
              </div>

              {tab === "run" ? (
                <div className="space-y-4">
                  <form onSubmit={handleRunPlaybook} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <div className="rounded-xl bg-slate-50 p-3 font-mono text-[11px] text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                      {selected.prompt_template}
                    </div>
                    {(selected.input_schema || []).length > 0 && (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {selected.input_schema.map((field) => (
                          <div key={field.name} className="space-y-1">
                            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              {field.label}
                              {field.required && <span className="ml-0.5 text-rose-500">*</span>}
                            </label>
                            {field.type === "select" && field.options?.length > 0 ? (
                              <select
                                required={field.required}
                                value={formValues[field.name] ?? ""}
                                onChange={(e) => setFormValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                              >
                                <option value="">Select...</option>
                                {field.options.map((opt) => (
                                  <option key={opt} value={opt}>{opt}</option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
                                required={field.required}
                                value={formValues[field.name] ?? ""}
                                placeholder={field.placeholder || ""}
                                onChange={(e) => setFormValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <select
                        value={runProfileId}
                        onChange={(e) => setRunProfileId(e.target.value)}
                        aria-label="Database profile for run"
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                      >
                        <option value="local">DB: Local MongoDB</option>
                        {dbProfiles
                          .filter((p) => p.profile_id && p.profile_id !== "local")
                          .map((p) => (
                            <option key={p.profile_id} value={p.profile_id}>
                              DB: {p.label || p.profile_id}
                            </option>
                          ))}
                      </select>
                      <div className="flex items-center gap-2">
                        {activeRunThreadId && onOpenThread && (
                          <button
                            type="button"
                            onClick={() => onOpenThread(activeRunThreadId)}
                            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            Open Thread
                          </button>
                        )}
                        {running ? (
                          <button
                            type="button"
                            onClick={handleStopRun}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700 cursor-pointer"
                          >
                            <StopIcon className="h-3 w-3" />
                            Stop
                          </button>
                        ) : (
                          <button
                            type="submit"
                            className="rounded-xl bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                          >
                            Run Playbook
                          </button>
                        )}
                      </div>
                    </div>
                  </form>

                  {runSteps.length > 0 && (
                    <PlanProgressCard
                      steps={runSteps}
                      paused={runPaused}
                      busy={running}
                      onResume={activeRunThreadId && onOpenThread ? () => onOpenThread(activeRunThreadId) : undefined}
                    />
                  )}

                  {runOutput && (
                    <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        Playbook Output
                      </div>
                      <MarkdownRenderer content={runOutput} />
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {(selected.run_history || []).length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900">
                      No runs recorded yet.
                    </div>
                  ) : (
                    selected.run_history.map((run) => (
                      <div key={run.run_id} className="rounded-2xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${statusBadge(run.status)}`}>
                              {run.status}
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              {new Date(run.started_at).toLocaleString()}
                            </span>
                          </div>
                          {onOpenThread && (
                            <button
                              type="button"
                              onClick={() => onOpenThread(run.thread_id)}
                              className="rounded-lg border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 cursor-pointer"
                            >
                              Open Thread
                            </button>
                          )}
                        </div>
                        {Object.keys(run.variables || {}).length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {Object.entries(run.variables).map(([k, v]) => (
                              <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                {k}={String(v)}
                              </span>
                            ))}
                          </div>
                        )}
                        {run.summary && (
                          <p className="mt-2 line-clamp-2 text-xs text-slate-600 dark:text-slate-300">
                            {run.summary}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
        </>
      )}
    </div>
  );
}
