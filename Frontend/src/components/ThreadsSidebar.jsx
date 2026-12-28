import { useMemo, useState } from "react";
import { getErrorMessage } from "../utils/axios.jsx";
import { formatTimestamp } from "../utils/fileHelpers.js";
import { BranchIcon, ChatIcon, EditIcon, PlusIcon, TrashIcon } from "./Icons.jsx";
import ConfirmAction from "./ui/ConfirmAction.jsx";
import EmptyState from "./ui/EmptyState.jsx";
import SearchInput from "./ui/SearchInput.jsx";

export default function ThreadsSidebar({
  threads,
  activeThreadId,
  loading,
  error,
  disabled,
  onNewChat,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
}) {
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [actionError, setActionError] = useState("");

  const filteredThreads = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return threads;
    return threads.filter(
      (t) =>
        t.title.toLowerCase().includes(query) ||
        (t.last_message || "").toLowerCase().includes(query)
    );
  }, [threads, search]);

  const startEditing = (thread) => {
    setActionError("");
    setConfirmDeleteId(null);
    setEditingId(thread.thread_id);
    setDraftTitle(thread.title);
  };

  const handleRenameSubmit = async (e, threadId) => {
    e.preventDefault();
    const trimmed = draftTitle.trim();
    if (!trimmed) return;
    setActionError("");
    setBusyId(threadId);
    try {
      await onRenameThread(threadId, trimmed);
      setEditingId(null);
    } catch (err) {
      setActionError(getErrorMessage(err, "Failed to rename chat"));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteConfirm = async (threadId) => {
    setActionError("");
    setBusyId(threadId);
    try {
      await onDeleteThread(threadId);
      setConfirmDeleteId(null);
    } catch (err) {
      setActionError(getErrorMessage(err, "Failed to delete chat"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <aside
      aria-label="Chat history"
      className="flex h-full flex-col bg-white dark:bg-slate-900"
    >
      <div className="border-b border-slate-200 p-3 dark:border-slate-800">
        <button
          type="button"
          onClick={onNewChat}
          disabled={disabled}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
        >
          <PlusIcon />
          New Chat
        </button>

        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search chat history..."
          className="mt-2.5"
        />
      </div>

      <div className="flex-1 overflow-y-auto p-2.5">
        {(error || actionError) && (
          <div className="mb-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
            {actionError || error}
          </div>
        )}

        {loading && threads.length === 0 ? (
          <div className="space-y-2 p-1" aria-label="Loading threads">
            <div className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            <div className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            <div className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
          </div>
        ) : filteredThreads.length === 0 ? (
          <EmptyState
            icon={<ChatIcon className="h-4 w-4" />}
            title={threads.length === 0 ? "No saved chats yet" : "No matching chats"}
            description={
              threads.length === 0
                ? "Start a conversation and it will be saved automatically."
                : "Try another search keyword."
            }
          />
        ) : (
          <ul className="space-y-1.5">
            {filteredThreads.map((thread) => {
              const isActive = thread.thread_id === activeThreadId;
              const isEditing = editingId === thread.thread_id;
              const isConfirming = confirmDeleteId === thread.thread_id;
              const isBusy = busyId === thread.thread_id;

              return (
                <li
                  key={thread.thread_id}
                  className={`group rounded-xl border p-2.5 transition ${
                    isActive
                      ? "border-slate-300 bg-slate-100/90 dark:border-slate-700 dark:bg-slate-800"
                      : "border-transparent hover:border-slate-200 hover:bg-slate-50 dark:hover:border-slate-800 dark:hover:bg-slate-800/60"
                  }`}
                >
                  {isEditing ? (
                    <form
                      onSubmit={(e) => handleRenameSubmit(e, thread.thread_id)}
                      className="space-y-2"
                    >
                      <input
                        type="text"
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        maxLength={120}
                        autoFocus
                        aria-label="Chat title"
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-slate-500 focus:outline-none dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="submit"
                          disabled={isBusy || !draftTitle.trim()}
                          className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          disabled={isBusy}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : isConfirming ? (
                    <div className="space-y-1.5">
                      <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                        &ldquo;{thread.title}&rdquo;
                      </p>
                      <ConfirmAction
                        label="Delete?"
                        busyLabel="Deleting..."
                        busy={isBusy}
                        onConfirm={() => handleDeleteConfirm(thread.thread_id)}
                        onCancel={() => setConfirmDeleteId(null)}
                      />
                    </div>
                  ) : (
                    <div>
                      <button
                        type="button"
                        onClick={() => onSelectThread(thread.thread_id)}
                        disabled={disabled}
                        className="w-full text-left cursor-pointer disabled:opacity-60"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            {(thread.branch_label || thread.parent_thread_id) && (
                              <span
                                title={thread.branch_label || "Branched conversation"}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-violet-100 px-1 py-0.5 text-[9px] font-semibold text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
                              >
                                <BranchIcon className="h-2.5 w-2.5" />
                                {thread.branch_label ? thread.branch_label.replace("Branch ", "B") : "B"}
                              </span>
                            )}
                            <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {thread.title}
                            </span>
                          </span>
                          <span className="shrink-0 rounded-full bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                            {thread.message_count || 0}
                          </span>
                        </div>
                        {thread.last_message && (
                          <p className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400">
                            {thread.last_message}
                          </p>
                        )}
                      </button>

                      <div className="mt-1.5 flex items-center justify-between">
                        <span className="text-[10px] text-slate-400 dark:text-slate-500">
                          {formatTimestamp(thread.updated_at)}
                        </span>
                        <div
                          className={`flex items-center gap-1 transition-opacity ${
                            isActive
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => startEditing(thread)}
                            title="Rename chat"
                            aria-label={`Rename ${thread.title}`}
                            className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100 cursor-pointer"
                          >
                            <EditIcon />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setConfirmDeleteId(thread.thread_id);
                            }}
                            title="Delete chat"
                            aria-label={`Delete ${thread.title}`}
                            className="rounded p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-400 cursor-pointer"
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
