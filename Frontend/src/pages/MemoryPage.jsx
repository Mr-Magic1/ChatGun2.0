import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BrainIcon,
  CheckIcon,
  DownloadIcon,
  EditIcon,
  LockIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
} from "../components/Icons.jsx";
import ConfirmAction from "../components/ui/ConfirmAction.jsx";
import EmptyState from "../components/ui/EmptyState.jsx";
import SearchInput from "../components/ui/SearchInput.jsx";
import { useToast } from "../hooks/useToast.js";
import {
  clearMemories,
  createMemory,
  deleteMemory,
  exportMemories,
  fetchMemories,
  fetchMemorySettings,
  getErrorMessage,
  importMemories,
  updateMemory,
  updateMemorySettings,
} from "../utils/axios.jsx";

const TYPES = ["semantic", "glossary", "episodic", "procedural"];

const TYPE_STYLES = {
  semantic:
    "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300",
  glossary:
    "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300",
  episodic:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
  procedural:
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
};

const EMPTY_FORM = {
  content: "",
  type: "semantic",
  scope: "global",
  sensitivity: "standard",
  tags: "",
  pinned: false,
};

function formatDateShort(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

export default function MemoryPage({ dbProfiles = [], focusMemoryId = null, onClearFocus }) {
  const { toast } = useToast();
  const [memories, setMemories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [autoExtract, setAutoExtract] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // Filters
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [scopeFilter, setScopeFilter] = useState("all");
  const [sensitivityFilter, setSensitivityFilter] = useState("all");
  const [pinnedOnly, setPinnedOnly] = useState(false);

  // Add / Inline edit
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_FORM);
  const [addError, setAddError] = useState("");
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(EMPTY_FORM);
  const [editError, setEditError] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [highlightedId, setHighlightedId] = useState(null);
  const importInputRef = useRef(null);
  const cardRefs = useRef(new Map());

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [list, settings] = await Promise.all([
        fetchMemories({ limit: 200 }),
        fetchMemorySettings().catch(() => ({ auto_extract: true })),
      ]);
      setMemories(list);
      setAutoExtract(settings.auto_extract !== false);
      return list;
    } catch (err) {
      setError(getErrorMessage(err, "Could not load Long-Term Memories."));
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchMemories({ limit: 200 }),
      fetchMemorySettings().catch(() => ({ auto_extract: true })),
    ])
      .then(([list, settings]) => {
        if (cancelled) return;
        setMemories(list);
        setAutoExtract(settings.auto_extract !== false);
        setError("");
        if (focusMemoryId) {
          const target = list.find((m) => m.memory_id === focusMemoryId);
          if (target) {
            setHighlightedId(target.memory_id);
            setEditingId(target.memory_id);
            setEditDraft({
              content: target.content,
              type: target.type || "semantic",
              scope: target.scope || "global",
              sensitivity: target.sensitivity || "standard",
              tags: (target.tags || []).join(", "),
              pinned: Boolean(target.pinned),
            });
            window.requestAnimationFrame(() => {
              cardRefs.current.get(target.memory_id)?.scrollIntoView({
                behavior: "smooth",
                block: "center",
              });
            });
          }
          onClearFocus?.();
        }
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Could not load Long-Term Memories."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [focusMemoryId]); // eslint-disable-line react-hooks/exhaustive-deps

  const scopeOptions = useMemo(() => {
    const set = new Set(["global"]);
    for (const p of dbProfiles) {
      if (p?.profile_id) set.add(`db_profile:${p.profile_id}`);
    }
    for (const m of memories) {
      if (m.scope) set.add(m.scope);
    }
    return [...set];
  }, [dbProfiles, memories]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memories.filter((m) => {
      if (typeFilter !== "all" && m.type !== typeFilter) return false;
      if (scopeFilter !== "all" && m.scope !== scopeFilter) return false;
      if (sensitivityFilter !== "all" && m.sensitivity !== sensitivityFilter) return false;
      if (pinnedOnly && !m.pinned) return false;
      if (q) {
        const hay = `${m.content} ${(m.tags || []).join(" ")} ${m.scope} ${m.type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [memories, search, typeFilter, scopeFilter, sensitivityFilter, pinnedOnly]);

  const handleToggleAutoExtract = async () => {
    if (savingSettings) return;
    const next = !autoExtract;
    setSavingSettings(true);
    try {
      const saved = await updateMemorySettings({ auto_extract: next });
      setAutoExtract(saved.auto_extract !== false);
      toast(
        saved.auto_extract
          ? "Auto-extract memories enabled."
          : "Auto-extract memories paused.",
        { tone: "info" }
      );
    } catch (err) {
      toast(getErrorMessage(err, "Could not update memory setting."), { tone: "error" });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!addForm.content.trim() || creating) return;
    setCreating(true);
    setAddError("");
    try {
      const created = await createMemory({
        content: addForm.content.trim(),
        type: addForm.type,
        scope: addForm.scope,
        sensitivity: addForm.sensitivity,
        tags: addForm.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        pinned: addForm.pinned,
      });
      setMemories((prev) => [created, ...prev]);
      setAddForm(EMPTY_FORM);
      setShowAdd(false);
      toast("Memory saved.", { tone: "success" });
    } catch (err) {
      setAddError(getErrorMessage(err, "Failed to save memory."));
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (mem) => {
    setEditingId(mem.memory_id);
    setEditError("");
    setEditDraft({
      content: mem.content,
      type: mem.type || "semantic",
      scope: mem.scope || "global",
      sensitivity: mem.sensitivity || "standard",
      tags: (mem.tags || []).join(", "),
      pinned: Boolean(mem.pinned),
    });
  };

  const handleSaveEdit = async (memoryId) => {
    if (!editDraft.content.trim() || savingEdit) return;
    setSavingEdit(true);
    setEditError("");
    try {
      const updated = await updateMemory(memoryId, {
        content: editDraft.content.trim(),
        type: editDraft.type,
        scope: editDraft.scope,
        sensitivity: editDraft.sensitivity,
        tags: editDraft.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        pinned: editDraft.pinned,
      });
      setMemories((prev) => prev.map((m) => (m.memory_id === memoryId ? updated : m)));
      setEditingId(null);
      setHighlightedId(null);
      toast("Memory updated.", { tone: "success" });
    } catch (err) {
      setEditError(getErrorMessage(err, "Failed to update memory."));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleTogglePin = async (mem) => {
    try {
      const updated = await updateMemory(mem.memory_id, { pinned: !mem.pinned });
      setMemories((prev) => {
        const next = prev.map((m) => (m.memory_id === mem.memory_id ? updated : m));
        return [...next].sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime();
        });
      });
      toast(updated.pinned ? "Memory pinned." : "Memory unpinned.", { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not update pin state."), { tone: "error" });
    }
  };

  const handleDeleteWithUndo = async (mem) => {
    try {
      await deleteMemory(mem.memory_id);
      setMemories((prev) => prev.filter((m) => m.memory_id !== mem.memory_id));
      if (editingId === mem.memory_id) setEditingId(null);
      toast("Memory deleted.", {
        tone: "info",
        duration: 6000,
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              const restored = await createMemory({
                content: mem.content,
                type: mem.type,
                scope: mem.scope,
                sensitivity: mem.sensitivity,
                tags: mem.tags || [],
                pinned: Boolean(mem.pinned),
                confidence: mem.confidence ?? 0.8,
              });
              setMemories((prev) => [restored, ...prev]);
              toast("Memory restored.", { tone: "success" });
            } catch (err) {
              toast(getErrorMessage(err, "Could not restore memory."), { tone: "error" });
            }
          },
        },
      });
    } catch (err) {
      toast(getErrorMessage(err, "Could not delete memory."), { tone: "error" });
    }
  };

  const handleExport = async () => {
    try {
      const bundle = await exportMemories();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `chatgun-memories-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(`Exported ${bundle.count ?? 0} memories.`, { tone: "success" });
    } catch (err) {
      toast(getErrorMessage(err, "Export failed."), { tone: "error" });
    }
  };

  const handleImportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const items = Array.isArray(parsed) ? parsed : parsed?.memories;
      if (!Array.isArray(items) || !items.length) {
        toast("JSON file must contain a non-empty memories array.", { tone: "warning" });
        return;
      }
      const res = await importMemories(items);
      await loadAll();
      toast(
        `Imported ${res.imported} (${res.skipped} skipped${
          res.rejected_secrets ? `, ${res.rejected_secrets} secrets blocked` : ""
        }).`,
        { tone: "success" }
      );
    } catch (err) {
      toast(getErrorMessage(err, "Invalid JSON import file."), { tone: "error" });
    }
  };

  const handleClearAll = async () => {
    setClearing(true);
    try {
      const res = await clearMemories(scopeFilter === "all" ? "all" : scopeFilter);
      setConfirmClear(false);
      await loadAll();
      toast(`Cleared ${res.deleted_count ?? 0} memories.`, { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not clear memories."), { tone: "error" });
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
      {/* Header */}
      <div className="border-b border-slate-200 bg-white px-4 py-4 dark:border-slate-800 dark:bg-slate-900 sm:px-6">
        <div className="mx-auto flex max-w-5xl flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BrainIcon className="h-5 w-5 text-slate-800 dark:text-slate-100" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Long-Term Memory
              </h2>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {memories.length}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Preferences, domain glossary terms, decisions, and rules shared across threads. Secrets and URIs are automatically blocked.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Global Auto-extract Toggle */}
            <button
              type="button"
              role="switch"
              aria-checked={autoExtract}
              disabled={savingSettings}
              onClick={handleToggleAutoExtract}
              className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer disabled:opacity-50 ${
                autoExtract
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300"
                  : "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  autoExtract ? "bg-emerald-500" : "bg-slate-400"
                }`}
              />
              Auto-extract: {autoExtract ? "ON" : "OFF"}
            </button>

            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleImportFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <UploadIcon className="h-3.5 w-3.5" />
              Import
            </button>
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <DownloadIcon className="h-3.5 w-3.5" />
              Export JSON
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAdd((prev) => !prev);
                setAddError("");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add Memory
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="mx-auto mt-3 flex max-w-5xl flex-wrap items-center gap-2">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search content, tags, scope..."
            className="w-full sm:w-64"
          />

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter by memory type"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="all">All types</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <select
            value={scopeFilter}
            onChange={(e) => setScopeFilter(e.target.value)}
            aria-label="Filter by scope"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="all">All scopes</option>
            {scopeOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={sensitivityFilter}
            onChange={(e) => setSensitivityFilter(e.target.value)}
            aria-label="Filter by sensitivity"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="all">All sensitivity</option>
            <option value="standard">standard</option>
            <option value="local_only">local_only</option>
          </select>

          <button
            type="button"
            aria-pressed={pinnedOnly}
            onClick={() => setPinnedOnly((p) => !p)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
              pinnedOnly
                ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            <PinIcon className="h-3 w-3" filled={pinnedOnly} />
            Pinned
          </button>

          <button
            type="button"
            onClick={loadAll}
            title="Refresh memories"
            aria-label="Refresh memories"
            className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 cursor-pointer"
          >
            <RefreshIcon className="h-3.5 w-3.5" />
          </button>

          {memories.length > 0 && (
            <div className="ml-auto">
              {confirmClear ? (
                <ConfirmAction
                  label={scopeFilter === "all" ? "Clear ALL?" : `Clear ${scopeFilter}?`}
                  confirmLabel="Clear"
                  busy={clearing}
                  onConfirm={handleClearAll}
                  onCancel={() => setConfirmClear(false)}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-600 transition hover:bg-rose-50 dark:border-rose-500/40 dark:bg-slate-900 dark:text-rose-400 dark:hover:bg-rose-500/10 cursor-pointer"
                >
                  {scopeFilter === "all" ? "Clear All" : "Clear Scope"}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-5xl space-y-3">
          {showAdd && (
            <form
              onSubmit={handleCreate}
              className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
            >
              <p className="mb-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                Add New Long-Term Memory
              </p>
              <textarea
                rows={2}
                value={addForm.content}
                onChange={(e) => setAddForm((f) => ({ ...f, content: e.target.value }))}
                placeholder='e.g. "Active users means status: verified" or "Always format currency in INR"'
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                required
              />
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <select
                  value={addForm.type}
                  onChange={(e) => setAddForm((f) => ({ ...f, type: e.target.value }))}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <select
                  value={addForm.scope}
                  onChange={(e) => setAddForm((f) => ({ ...f, scope: e.target.value }))}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {scopeOptions.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <select
                  value={addForm.sensitivity}
                  onChange={(e) => setAddForm((f) => ({ ...f, sensitivity: e.target.value }))}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="standard">standard</option>
                  <option value="local_only">local_only (never sent to cloud)</option>
                </select>
                <input
                  type="text"
                  value={addForm.tags}
                  onChange={(e) => setAddForm((f) => ({ ...f, tags: e.target.value }))}
                  placeholder="tags, comma, separated"
                  className="min-w-36 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={addForm.pinned}
                    onChange={(e) => setAddForm((f) => ({ ...f, pinned: e.target.checked }))}
                  />
                  Pin
                </label>
              </div>
              {addError && (
                <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
                  {addError}
                </p>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating || !addForm.content.trim()}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                >
                  {creating ? "Saving..." : "Save Memory"}
                </button>
              </div>
            </form>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-2.5">
              {[1, 2, 3].map((k) => (
                <div
                  key={k}
                  className="h-20 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<BrainIcon className="h-5 w-5" />}
              title={memories.length === 0 ? "No Long-Term Memories yet" : "No matching memories"}
              description={
                memories.length === 0
                  ? 'Chat naturally, or say "Remember that I prefer INR currency." You can also add a memory manually above.'
                  : "Try clearing one of your search or dropdown filters."
              }
            />
          ) : (
            filtered.map((mem) => {
              const isEditing = editingId === mem.memory_id;
              const isHighlighted = highlightedId === mem.memory_id;
              return (
                <div
                  key={mem.memory_id}
                  ref={(el) => {
                    if (el) cardRefs.current.set(mem.memory_id, el);
                    else cardRefs.current.delete(mem.memory_id);
                  }}
                  className={`rounded-2xl border bg-white p-4 transition dark:bg-slate-900 ${
                    isHighlighted
                      ? "border-violet-400 ring-2 ring-violet-200 dark:border-violet-500 dark:ring-violet-500/20"
                      : "border-slate-200 dark:border-slate-800"
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-2.5">
                      <textarea
                        rows={2}
                        value={editDraft.content}
                        onChange={(e) =>
                          setEditDraft((d) => ({ ...d, content: e.target.value }))
                        }
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-slate-500 focus:bg-white focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={editDraft.type}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, type: e.target.value }))
                          }
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                        >
                          {TYPES.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                        <select
                          value={editDraft.scope}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, scope: e.target.value }))
                          }
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                        >
                          {scopeOptions.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                        <select
                          value={editDraft.sensitivity}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, sensitivity: e.target.value }))
                          }
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                        >
                          <option value="standard">standard</option>
                          <option value="local_only">local_only</option>
                        </select>
                        <input
                          type="text"
                          value={editDraft.tags}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, tags: e.target.value }))
                          }
                          placeholder="tags"
                          className="min-w-32 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                        />
                        <label className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={editDraft.pinned}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, pinned: e.target.checked }))
                            }
                          />
                          Pin
                        </label>
                      </div>
                      {editError && (
                        <p className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
                          {editError}
                        </p>
                      )}
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setHighlightedId(null);
                            setEditError("");
                          }}
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={savingEdit || !editDraft.content.trim()}
                          onClick={() => handleSaveEdit(mem.memory_id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                        >
                          <CheckIcon className="h-3 w-3" />
                          {savingEdit ? "Saving..." : "Save"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                              TYPE_STYLES[mem.type] || TYPE_STYLES.semantic
                            }`}
                          >
                            {mem.type}
                          </span>
                          <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {mem.scope}
                          </span>
                          {mem.sensitivity === "local_only" && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300">
                              <LockIcon className="h-2.5 w-2.5" />
                              local_only
                            </span>
                          )}
                          {mem.pinned && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white dark:bg-slate-100 dark:text-slate-900">
                              <PinIcon className="h-2.5 w-2.5" filled />
                              Pinned
                            </span>
                          )}
                        </div>

                        <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-100">
                          {mem.content}
                        </p>

                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
                          <span>Confidence: {Math.round((mem.confidence ?? 0.8) * 100)}%</span>
                          <span>Used: {mem.usage_count || 0}×</span>
                          {mem.last_used_at && (
                            <span>Last used {formatDateShort(mem.last_used_at)}</span>
                          )}
                          {(mem.tags || []).map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleTogglePin(mem)}
                          title={mem.pinned ? "Unpin memory" : "Pin memory"}
                          aria-label={mem.pinned ? "Unpin memory" : "Pin memory"}
                          className={`rounded-lg border p-1.5 transition cursor-pointer ${
                            mem.pinned
                              ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                              : "border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
                          }`}
                        >
                          <PinIcon className="h-3.5 w-3.5" filled={Boolean(mem.pinned)} />
                        </button>
                        <button
                          type="button"
                          onClick={() => startEdit(mem)}
                          title="Edit memory"
                          aria-label="Edit memory"
                          className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <EditIcon className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteWithUndo(mem)}
                          title="Delete memory"
                          aria-label="Delete memory"
                          className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-400 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/15 dark:hover:text-rose-300 cursor-pointer"
                        >
                          <TrashIcon className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
