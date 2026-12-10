import { useCallback, useEffect, useState } from "react";
import ChatArea from "../components/ChatArea.jsx";
import FilePreviewModal from "../components/FilePreviewModal.jsx";
import FilesPanel from "../components/FilesPanel.jsx";
import ThreadsSidebar from "../components/ThreadsSidebar.jsx";
import {
  checkHealth,
  deleteGeneratedFile,
  deleteThread,
  fetchGeneratedFiles,
  fetchThreadHistory,
  fetchThreads,
  renameThread,
  sendChatMessage,
} from "../utils/axios.jsx";

const ACTIVE_THREAD_STORAGE_KEY = "chatgun_active_thread_id";

function createId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function getInitialThreadId() {
  const saved = localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
  if (saved) return saved;
  const next = createId();
  localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, next);
  return next;
}

export default function Home() {
  const [activeThreadId, setActiveThreadId] = useState(getInitialThreadId);
  const [activeThreadTitle, setActiveThreadTitle] = useState("New Chat");
  const [memoryCount, setMemoryCount] = useState(0);
  const [messages, setMessages] = useState([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [sending, setSending] = useState(false);

  const [threads, setThreads] = useState([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [threadsError, setThreadsError] = useState("");

  const [files, setFiles] = useState([]);
  const [filesLoading, setFilesLoading] = useState(true);
  const [filesError, setFilesError] = useState("");

  const [backendOnline, setBackendOnline] = useState(null);
  const [previewFile, setPreviewFile] = useState(null);
  const [mobileTab, setMobileTab] = useState("chat");
  const [showThreadsDesktop, setShowThreadsDesktop] = useState(true);
  const [showFilesDesktop, setShowFilesDesktop] = useState(true);

  const loadFiles = useCallback(async () => {
    setFilesLoading(true);
    setFilesError("");
    try {
      const list = await fetchGeneratedFiles();
      setFiles(list);
    } catch (err) {
      setFilesError(
        err.response?.data?.detail || err.message || "Could not load files"
      );
    } finally {
      setFilesLoading(false);
    }
  }, []);

  const loadThreads = useCallback(async () => {
    setThreadsLoading(true);
    setThreadsError("");
    try {
      const list = await fetchThreads();
      setThreads(list);
      return list;
    } catch (err) {
      setThreadsError(
        err.response?.data?.detail || err.message || "Could not load chat history"
      );
      return [];
    } finally {
      setThreadsLoading(false);
    }
  }, []);

  const openThread = useCallback(async (threadId) => {
    setActiveThreadId(threadId);
    setLoadingThread(true);
    try {
      const data = await fetchThreadHistory(threadId);
      setMessages(
        (data.messages || []).map((m) => ({
          id: m.message_id || createId(),
          role: m.role,
          content: m.content,
          intent: m.intent,
          file_type: m.file_type,
          file_id: m.file_id,
          file_url: m.file_url,
        }))
      );
      setActiveThreadTitle(data.thread?.title || "Chat");
      setMemoryCount(
        data.memory_message_count ?? (data.messages ? data.messages.length : 0)
      );
    } catch {
      setMessages([]);
      setActiveThreadTitle("New Chat");
      setMemoryCount(0);
    } finally {
      setLoadingThread(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const savedThreadId = localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);

    checkHealth()
      .then(() => {
        if (!cancelled) setBackendOnline(true);
      })
      .catch(() => {
        if (!cancelled) setBackendOnline(false);
      });

    fetchGeneratedFiles()
      .then((list) => {
        if (!cancelled) {
          setFiles(list);
          setFilesError("");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFilesError(
            err.response?.data?.detail || err.message || "Could not load files"
          );
        }
      })
      .finally(() => {
        if (!cancelled) setFilesLoading(false);
      });

    fetchThreads()
      .then(async (list) => {
        if (cancelled) return;
        setThreads(list);
        setThreadsError("");

        const targetId =
          savedThreadId && list.some((t) => t.thread_id === savedThreadId)
            ? savedThreadId
            : null;
        if (targetId) {
          await openThread(targetId);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setThreadsError(
            err.response?.data?.detail ||
              err.message ||
              "Could not load chat history"
          );
        }
      })
      .finally(() => {
        if (!cancelled) setThreadsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [openThread]);

  useEffect(() => {
    localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, activeThreadId);
  }, [activeThreadId]);

  const handleNewChat = () => {
    if (sending) return;
    const nextId = createId();
    setActiveThreadId(nextId);
    setActiveThreadTitle("New Chat");
    setMemoryCount(0);
    setMessages([]);
    setMobileTab("chat");
  };

  const handleSelectThread = async (threadId) => {
    if (sending || threadId === activeThreadId) {
      setMobileTab("chat");
      return;
    }
    await openThread(threadId);
    setMobileTab("chat");
  };

  const handleSend = async (text) => {
    const userMsg = {
      id: createId(),
      role: "user",
      content: text,
    };
    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const data = await sendChatMessage(text, activeThreadId);
      setBackendOnline(true);

      const assistantMsg = {
        id: createId(),
        role: "assistant",
        content: data.response || "Done.",
        intent: data.intent,
        file_type: data.file_type,
        file_id: data.file_id,
        file_url: data.file_url,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      if (data.thread_title) {
        setActiveThreadTitle(data.thread_title);
      }
      setMemoryCount((prev) => prev + 2);

      await loadThreads();
      if (data.file_id || data.file_url) {
        await loadFiles();
      }
    } catch (err) {
      const detail =
        err.response?.data?.detail ||
        err.message ||
        "Unable to reach ChatGun AI service.";
      setMessages((prev) => [
        ...prev,
        {
          id: createId(),
          role: "assistant",
          content: `Error: ${detail}`,
          isError: true,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleRenameThread = async (threadId, title) => {
    const updated = await renameThread(threadId, title);
    setThreads((prev) =>
      prev.map((t) =>
        t.thread_id === threadId ? { ...t, title: updated.title } : t
      )
    );
    if (threadId === activeThreadId) {
      setActiveThreadTitle(updated.title);
    }
  };

  const handleDeleteThread = async (threadId) => {
    await deleteThread(threadId);
    const remaining = threads.filter((t) => t.thread_id !== threadId);
    setThreads(remaining);
    if (threadId === activeThreadId) {
      if (remaining.length > 0) {
        await openThread(remaining[0].thread_id);
      } else {
        handleNewChat();
      }
    }
  };

  const handleDeleteFile = async (fileId) => {
    await deleteGeneratedFile(fileId);
    setFiles((prev) => prev.filter((item) => item.file_id !== fileId));
    if (previewFile?.file_id === fileId) {
      setPreviewFile(null);
    }
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      {/* Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowThreadsDesktop((prev) => !prev)}
            title={showThreadsDesktop ? "Hide chat history" : "Show chat history"}
            className="hidden rounded-lg border border-slate-200 p-1.5 text-slate-600 transition hover:bg-slate-50 lg:inline-flex cursor-pointer"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>

          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-sm font-bold text-white">
            C
          </div>
          <div>
            <h1 className="text-sm font-semibold leading-none text-slate-900">
              ChatGun
            </h1>
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  backendOnline === true
                    ? "bg-emerald-500"
                    : backendOnline === false
                      ? "bg-rose-500"
                      : "bg-amber-400"
                }`}
              />
              <span>
                {backendOnline === true
                  ? "AI Service Connected"
                  : backendOnline === false
                    ? "AI Service Offline"
                    : "Connecting..."}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Mobile Tab Switcher */}
          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 lg:hidden">
            <button
              type="button"
              onClick={() => setMobileTab("threads")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                mobileTab === "threads"
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600"
              }`}
            >
              Chats ({threads.length})
            </button>
            <button
              type="button"
              onClick={() => setMobileTab("chat")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                mobileTab === "chat"
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600"
              }`}
            >
              Chat
            </button>
            <button
              type="button"
              onClick={() => setMobileTab("files")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                mobileTab === "files"
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600"
              }`}
            >
              Files ({files.length})
            </button>
          </div>

          <button
            type="button"
            onClick={handleNewChat}
            disabled={sending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            New Chat
          </button>

          <button
            type="button"
            onClick={() => setShowFilesDesktop((prev) => !prev)}
            className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 lg:inline-flex cursor-pointer"
          >
            <span>{showFilesDesktop ? "Hide Files" : `Files (${files.length})`}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Chat Threads / History */}
        <section
          className={`w-full shrink-0 border-r border-slate-200 bg-white lg:w-72 ${
            mobileTab === "threads" ? "block" : "hidden"
          } ${showThreadsDesktop ? "lg:block" : "lg:hidden"}`}
        >
          <ThreadsSidebar
            threads={threads}
            activeThreadId={activeThreadId}
            loading={threadsLoading}
            error={threadsError}
            disabled={sending}
            onNewChat={handleNewChat}
            onSelectThread={handleSelectThread}
            onRenameThread={handleRenameThread}
            onDeleteThread={handleDeleteThread}
          />
        </section>

        {/* Center: Chat Area */}
        <section
          className={`min-w-0 flex-1 ${
            mobileTab === "chat" ? "block" : "hidden"
          } lg:block`}
        >
          <ChatArea
            threadTitle={activeThreadTitle}
            memoryCount={memoryCount}
            loadingThread={loadingThread}
            messages={messages}
            sending={sending}
            onSend={handleSend}
            onPreviewFile={setPreviewFile}
          />
        </section>

        {/* Right Panel: Dedicated Generated Files Area */}
        <section
          className={`w-full shrink-0 border-l border-slate-200 bg-white lg:w-88 xl:w-96 ${
            mobileTab === "files" ? "block" : "hidden"
          } ${showFilesDesktop ? "lg:block" : "lg:hidden"}`}
        >
          <FilesPanel
            files={files}
            loading={filesLoading}
            error={filesError}
            onRefresh={loadFiles}
            onPreview={setPreviewFile}
            onDelete={handleDeleteFile}
          />
        </section>
      </main>

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
      />
    </div>
  );
}
