import { useMemo, useState } from "react";
import { formatTimestamp } from "../utils/fileHelpers.js";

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
      setActionError(
        err.response?.data?.detail || err.message || "Failed to rename chat"
      );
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
      setActionError(
        err.response?.data?.detail || err.message || "Failed to delete chat"
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <aside className="flex h-full flex-col bg-white">
      <div className="border-b border-slate-200 p-3">
        <button
          type="button"
          onClick={onNewChat}
          disabled={disabled}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
        >
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          New Chat
        </button>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search chat history..."
          className="mt-2.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none"
        />
      </div>

      <div className="flex-1 overflow-y-auto p-2.5">
        {(error || actionError) && (
          <div className="mb-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {actionError || error}
          </div>
        )}

        {loading && threads.length === 0 ? (
          <div className="flex h-32 items-center justify-center text-xs text-slate-500">
            Loading threads...
          </div>
        ) : filteredThreads.length === 0 ? (
          <div className="flex h-40 flex-col items-center justify-center px-3 text-center">
            <p className="text-xs font-medium text-slate-700">
              {threads.length === 0 ? "No saved chats yet" : "No matching chats"}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {threads.length === 0
                ? "Start a conversation and it will be saved automatically."
                : "Try another search keyword."}
            </p>
          </div>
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
                      ? "border-slate-300 bg-slate-100/90"
                      : "border-transparent hover:border-slate-200 hover:bg-slate-50"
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
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="submit"
                          disabled={isBusy || !draftTitle.trim()}
                          className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          disabled={isBusy}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : isConfirming ? (
                    <div className="space-y-2">
                      <p className="truncate text-xs font-medium text-rose-700">
                        Delete &ldquo;{thread.title}&rdquo;?
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDeleteConfirm(thread.thread_id)}
                          disabled={isBusy}
                          className="rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                        >
                          {isBusy ? "Deleting..." : "Confirm"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          disabled={isBusy}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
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
                          <span className="truncate text-xs font-semibold text-slate-900">
                            {thread.title}
                          </span>
                          <span className="shrink-0 rounded-full bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {thread.message_count || 0}
                          </span>
                        </div>
                        {thread.last_message && (
                          <p className="mt-1 truncate text-[11px] text-slate-500">
                            {thread.last_message}
                          </p>
                        )}
                      </button>

                      <div className="mt-1.5 flex items-center justify-between">
                        <span className="text-[10px] text-slate-400">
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
                            className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
                          >
                            <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M12 20h9" />
                              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setConfirmDeleteId(thread.thread_id);
                            }}
                            title="Delete chat"
                            className="rounded p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                          >
                            <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                            </svg>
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
