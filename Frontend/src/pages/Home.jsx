import { useCallback, useEffect, useState } from "react";
import ChatArea from "../components/ChatArea.jsx";
import DevFlowPanel from "../components/DevFlowPanel.jsx";
import FilePreviewModal from "../components/FilePreviewModal.jsx";
import FilesPanel from "../components/FilesPanel.jsx";
import { PlusIcon, SidebarIcon } from "../components/Icons.jsx";
import LibraryPicker from "../components/LibraryPicker.jsx";
import ThreadsSidebar from "../components/ThreadsSidebar.jsx";
import { useChatFiles } from "../hooks/useChatFiles.js";
import {
  approveDbWrite,
  checkHealth,
  deleteGeneratedFile,
  deleteThread,
  fetchDbApprovals,
  fetchGeneratedFiles,
  fetchThreadHistory,
  fetchThreads,
  getErrorMessage,
  rejectDbWrite,
  renameThread,
  streamChatMessage,
  uploadFileForRag,
} from "../utils/axios.jsx";

const ACTIVE_THREAD_KEY = "chatgun_active_thread_id";

function createId() {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function getInitialThreadId() {
  const saved = localStorage.getItem(ACTIVE_THREAD_KEY);
  if (saved) return saved;
  const next = createId();
  localStorage.setItem(ACTIVE_THREAD_KEY, next);
  return next;
}

function mapMessage(m) {
  return {
    id: m.message_id || createId(),
    role: m.role,
    content: m.content,
    intent: m.intent,
    file_type: m.file_type,
    file_id: m.file_id,
    file_name: m.file_name,
    display_name: m.display_name,
    cloud_url: m.cloud_url,
    preview_url: m.preview_url,
    download_url: m.download_url,
    rag_sources: m.rag_sources || [],
    pending_approvals: m.pending_approvals || [],
  };
}

export default function Home() {
  const [activeThreadId, setActiveThreadId] = useState(getInitialThreadId);
  const [activeThreadTitle, setActiveThreadTitle] = useState("New Chat");
  const [memoryCount, setMemoryCount] = useState(0);
  const [memoryStats, setMemoryStats] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const chatFiles = useChatFiles(activeThreadId);
  const rememberFiles = chatFiles.remember;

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
  const [showDevFlow, setShowDevFlow] = useState(false);

  const loadFiles = useCallback(async () => {
    setFilesLoading(true);
    setFilesError("");
    try {
      setFiles(await fetchGeneratedFiles());
    } catch (err) {
      setFilesError(getErrorMessage(err, "Could not load files"));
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
      setThreadsError(getErrorMessage(err, "Could not load chat history"));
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
      const mapped = (data.messages || []).map(mapMessage);
      setMessages(mapped);
      setActiveThreadTitle(data.thread?.title || "Chat");
      setMemoryCount(data.memory_message_count ?? (data.messages?.length || 0));
      setMemoryStats(data.memory || null);
      rememberFiles(threadId, data.files || []);

      if (mapped.some((m) => m.pending_approvals?.length > 0)) {
        fetchDbApprovals("all", 100)
          .then((res) => {
            const byId = new Map((res.approvals || []).map((a) => [a.approval_id, a]));
            setMessages((prev) =>
              prev.map((m) =>
                m.pending_approvals?.length
                  ? {
                      ...m,
                      pending_approvals: m.pending_approvals.map((a) => {
                        const live = byId.get(a.approval_id);
                        return live ? { ...a, ...live } : a;
                      }),
                    }
                  : m
              )
            );
          })
          .catch(() => {
            // Keep stored approval snapshot if live status check fails.
          });
      }
    } catch {
      setMessages([]);
      setActiveThreadTitle("New Chat");
      setMemoryCount(0);
      setMemoryStats(null);
    } finally {
      setLoadingThread(false);
    }
  }, [rememberFiles]);

  useEffect(() => {
    let cancelled = false;
    const savedThreadId = localStorage.getItem(ACTIVE_THREAD_KEY);

    checkHealth()
      .then(() => !cancelled && setBackendOnline(true))
      .catch(() => !cancelled && setBackendOnline(false));

    fetchGeneratedFiles()
      .then((list) => {
        if (!cancelled) {
          setFiles(list);
          setFilesError("");
        }
      })
      .catch((err) => !cancelled && setFilesError(getErrorMessage(err, "Could not load files")))
      .finally(() => !cancelled && setFilesLoading(false));

    fetchThreads()
      .then(async (list) => {
        if (cancelled) return;
        setThreads(list);
        setThreadsError("");
        if (savedThreadId && list.some((t) => t.thread_id === savedThreadId)) {
          await openThread(savedThreadId);
        }
      })
      .catch((err) => !cancelled && setThreadsError(getErrorMessage(err, "Could not load chat history")))
      .finally(() => !cancelled && setThreadsLoading(false));

    return () => {
      cancelled = true;
    };
  }, [openThread]);

  useEffect(() => {
    localStorage.setItem(ACTIVE_THREAD_KEY, activeThreadId);
  }, [activeThreadId]);

  const handleNewChat = () => {
    if (sending) return;
    setActiveThreadId(createId());
    setActiveThreadTitle("New Chat");
    setMemoryCount(0);
    setMemoryStats(null);
    setMessages([]);
    setMobileTab("chat");
  };

  const handleSelectThread = async (threadId) => {
    if (!sending && threadId !== activeThreadId) {
      await openThread(threadId);
    }
    setMobileTab("chat");
  };

  const handleSend = async (text) => {
    const userMsgId = createId();
    const assistantMsgId = createId();
    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: text },
      {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        isStreaming: true,
        streamStatus: "Thinking...",
      },
    ]);
    setSending(true);

    const statusLabels = {
      document: "Generating document...",
      image: "Generating image...",
      calculation: "Calculating...",
      rag: "Searching uploaded files...",
      database: "Querying local MongoDB...",
      chat: "Writing response...",
      unknown: "Thinking...",
    };

    try {
      const data = await streamChatMessage(text, activeThreadId, {
        onStatus: ({ intent }) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, intent, streamStatus: statusLabels[intent] || "Thinking..." }
                : m
            )
          );
        },
        onToken: (tokenText) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, content: m.content + tokenText }
                : m
            )
          );
        },
      });

      setBackendOnline(true);
      if (data) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...mapMessage({
                    message_id: assistantMsgId,
                    role: "assistant",
                    content: data.response || m.content || "Done.",
                    ...data,
                  }),
                  isStreaming: false,
                }
              : m
          )
        );
        if (data.thread_title) setActiveThreadTitle(data.thread_title);
        const mem = data.debug_flow?.memory;
        if (mem) {
          setMemoryStats(mem);
          setMemoryCount(mem.total_messages ?? messages.length + 2);
        } else {
          setMemoryCount((prev) => prev + 2);
        }
        await loadThreads();
        if (data.file_id) await loadFiles();
      }
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: `Error: ${getErrorMessage(err, "Unable to reach ChatGun server.")}`,
                isError: true,
                isStreaming: false,
              }
            : m
        )
      );
    } finally {
      setSending(false);
    }
  };

  const handleUploadFile = async (file) => {
    setUploading(true);
    try {
      const res = await uploadFileForRag(file, activeThreadId);
      chatFiles.remember(activeThreadId, res.attached || []);
      await Promise.all([loadFiles(), loadThreads()]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: createId(),
          role: "assistant",
          content: `Upload error: ${getErrorMessage(err, "Failed to upload file.")}`,
          isError: true,
        },
      ]);
    } finally {
      setUploading(false);
    }
  };

  const handleAttach = async (fileIds) => {
    await chatFiles.attach(fileIds);
    await loadThreads();
  };

  const handleRenameThread = async (threadId, title) => {
    const updated = await renameThread(threadId, title);
    setThreads((prev) =>
      prev.map((t) => (t.thread_id === threadId ? { ...t, title: updated.title } : t))
    );
    if (threadId === activeThreadId) setActiveThreadTitle(updated.title);
  };

  const handleDeleteThread = async (threadId) => {
    await deleteThread(threadId);
    const remaining = threads.filter((t) => t.thread_id !== threadId);
    setThreads(remaining);
    if (threadId === activeThreadId) {
      if (remaining.length > 0) await openThread(remaining[0].thread_id);
      else handleNewChat();
    }
  };

  const handleDeleteFile = async (fileId) => {
    await deleteGeneratedFile(fileId);
    setFiles((prev) => prev.filter((item) => item.file_id !== fileId));
    rememberFiles(
      activeThreadId,
      chatFiles.attached.filter((item) => item.file_id !== fileId)
    );
    if (previewFile?.file_id === fileId) setPreviewFile(null);
  };

  const patchApprovalInMessages = useCallback((approvalId, patch) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.pending_approvals?.some((a) => a.approval_id === approvalId)
          ? {
              ...m,
              pending_approvals: m.pending_approvals.map((a) =>
                a.approval_id === approvalId ? { ...a, ...patch } : a
              ),
            }
          : m
      )
    );
  }, []);

  const handleApproveDbWrite = useCallback(
    async (approvalId, { confirmId, note }) => {
      const res = await approveDbWrite(approvalId, { confirmId, note });
      patchApprovalInMessages(approvalId, {
        status: res.status || "executed",
        decided_by: "ui:demo-user",
        decision_note: note || "",
        result: res.result ?? res,
      });
      return res;
    },
    [patchApprovalInMessages]
  );

  const handleRejectDbWrite = useCallback(
    async (approvalId, note) => {
      const res = await rejectDbWrite(approvalId, note);
      patchApprovalInMessages(approvalId, {
        status: res.approval?.status || res.status || "rejected",
        decided_by: res.approval?.decided_by || "mcp_client",
        decision_note: res.approval?.decision_note || note || "",
      });
      return res;
    },
    [patchApprovalInMessages]
  );

  const statusColor =
    backendOnline === true
      ? "bg-emerald-500"
      : backendOnline === false
        ? "bg-rose-500"
        : "bg-amber-400";
  const statusLabel =
    backendOnline === true
      ? "AI Service Connected"
      : backendOnline === false
        ? "AI Service Offline"
        : "Connecting...";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowThreadsDesktop((prev) => !prev)}
            title={showThreadsDesktop ? "Hide chat history" : "Show chat history"}
            className="hidden rounded-lg border border-slate-200 p-1.5 text-slate-600 transition hover:bg-slate-50 lg:inline-flex cursor-pointer"
          >
            <SidebarIcon />
          </button>

          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-sm font-bold text-white">
            C
          </div>
          <div>
            <h1 className="text-sm font-semibold leading-none text-slate-900">ChatGun</h1>
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
              <span className={`h-1.5 w-1.5 rounded-full ${statusColor}`} />
              <span>{statusLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 lg:hidden">
            {[
              ["threads", `Chats (${threads.length})`],
              ["chat", "Chat"],
              ["files", `Files (${files.length})`],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMobileTab(id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  mobileTab === id ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleNewChat}
            disabled={sending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <PlusIcon />
            New Chat
          </button>

          <button
            type="button"
            onClick={() => setShowFilesDesktop((prev) => !prev)}
            className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 lg:inline-flex cursor-pointer"
          >
            {showFilesDesktop ? "Hide Files" : `Files (${files.length})`}
          </button>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 overflow-hidden">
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

        <section
          className={`min-w-0 flex-1 ${mobileTab === "chat" ? "block" : "hidden"} lg:block`}
        >
          <ChatArea
            threadTitle={activeThreadTitle}
            memoryCount={memoryCount}
            loadingThread={loadingThread}
            messages={messages}
            sending={sending}
            uploading={uploading}
            onSend={handleSend}
            onUploadFile={handleUploadFile}
            attachedFiles={chatFiles.attached}
            onDetachFile={chatFiles.detach}
            onOpenLibrary={() => setLibraryOpen(true)}
            onPreviewFile={setPreviewFile}
            onApproveDbWrite={handleApproveDbWrite}
            onRejectDbWrite={handleRejectDbWrite}
          />
        </section>

        <section
          className={`w-full shrink-0 border-l border-slate-200 bg-white lg:w-88 xl:w-96 ${
            mobileTab === "files" ? "block" : "hidden"
          } ${showFilesDesktop ? "lg:block" : "lg:hidden"}`}
        >
          <FilesPanel
            files={files}
            activeThreadId={activeThreadId}
            attachedFiles={chatFiles.attached}
            loading={filesLoading}
            error={filesError}
            onRefresh={loadFiles}
            onPreview={setPreviewFile}
            onDelete={handleDeleteFile}
          />
        </section>
      </main>

      {import.meta.env.DEV && (
        <DevFlowPanel
          activeThreadId={activeThreadId}
          mongoMessageCount={messages.length}
          memoryStats={memoryStats}
          filesCount={files.length}
          open={showDevFlow}
          onToggle={() => setShowDevFlow((prev) => !prev)}
        />
      )}

      <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />

      {libraryOpen && (
        <LibraryPicker
          files={files}
          attached={chatFiles.attached}
          onAttach={handleAttach}
          onClose={() => setLibraryOpen(false)}
        />
      )}
    </div>
  );
}
