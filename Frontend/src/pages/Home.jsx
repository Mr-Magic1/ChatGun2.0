import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AppNavRail from "../components/AppNavRail.jsx";
import AuthModal from "../components/AuthModal.jsx";
import ChatArea from "../components/ChatArea.jsx";
import CommandPalette from "../components/CommandPalette.jsx";
import DbProfileSwitcher from "../components/DbProfileSwitcher.jsx";
import DevFlowPanel from "../components/DevFlowPanel.jsx";
import FilePreviewModal from "../components/FilePreviewModal.jsx";
import FilesPanel from "../components/FilesPanel.jsx";
import { BrainIcon, CloseIcon, ColumnsIcon, CommandIcon, PlusIcon, ShieldIcon, SidebarIcon } from "../components/Icons.jsx";
import LibraryPicker from "../components/LibraryPicker.jsx";
import PdfCitationViewer from "../components/PdfCitationViewer.jsx";
import ThreadsSidebar from "../components/ThreadsSidebar.jsx";
import StatusBadge from "../components/ui/StatusBadge.jsx";
import { ApprovalsView, SettingsView, UpcomingView } from "../components/WorkspaceViews.jsx";
import DashboardsPage from "./DashboardsPage.jsx";
import McpRegistryPage from "./McpRegistryPage.jsx";
import MemoryPage from "./MemoryPage.jsx";
import PlaybooksPage from "./PlaybooksPage.jsx";
import { useChatFiles } from "../hooks/useChatFiles.js";
import { useTheme } from "../hooks/useTheme.js";
import { useToast } from "../hooks/useToast.js";
import {
  approveDbWrite,
  checkHealth,
  createMemory,
  createPlaybook,
  deleteGeneratedFile,
  deleteMemory,
  deleteThread,
  fetchAuthConfig,
  fetchCurrentUser,
  fetchDbApprovals,
  fetchDbProfiles,
  fetchGeneratedFiles,
  fetchLlmStatus,
  fetchThreadHistory,
  fetchThreads,
  forkThread,
  getErrorMessage,
  logoutAccount,
  onAuthExpired,
  pinDashboardWidget,
  reindexFile,
  rejectDbWrite,
  renameThread,
  rollbackDbWrite,
  setThreadDbProfile,
  setThreadIncognito,
  setThreadPrivacy,
  streamChatMessage,
  uploadFileForRag,
} from "../utils/axios.jsx";

const ACTIVE_THREAD_KEY = "chatgun_active_thread_id";
const NAV_COLLAPSED_KEY = "chatgun_nav_collapsed";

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
    plan_steps: m.plan_steps || [],
    plan_paused: Boolean(m.plan_paused),
    data_blocks: m.data_blocks || [],
    memories_used: m.memories_used || [],
    memory_saved: m.memory_saved || null,
    forget_candidates: m.forget_candidates || [],
  };
}

function sortThreadsByRecent(list) {
  return [...list].sort(
    (a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime()
  );
}

export default function Home() {
  const { theme, setTheme, cycleTheme } = useTheme();
  const { toast } = useToast();

  const [activeView, setActiveView] = useState("chats");
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try {
      return localStorage.getItem(NAV_COLLAPSED_KEY) === "true";
    } catch {
      return true;
    }
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [authMode, setAuthMode] = useState("dev");
  const [authUser, setAuthUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);

  const [activeThreadId, setActiveThreadId] = useState(getInitialThreadId);
  const [activeThreadTitle, setActiveThreadTitle] = useState("New Chat");
  const [memoryCount, setMemoryCount] = useState(0);
  const [memoryStats, setMemoryStats] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadQueue, setUploadQueue] = useState([]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const chatFiles = useChatFiles(activeThreadId);
  const rememberFiles = chatFiles.remember;

  const [threads, setThreads] = useState([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [threadsError, setThreadsError] = useState("");

  const [files, setFiles] = useState([]);
  const [filesLoading, setFilesLoading] = useState(true);
  const [filesError, setFilesError] = useState("");

  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [dbProfiles, setDbProfiles] = useState([]);
  const [activeDbProfileId, setActiveDbProfileId] = useState("local");
  const [activeThreadIncognito, setActiveThreadIncognito] = useState(false);
  const [activeThreadLocalOnly, setActiveThreadLocalOnly] = useState(false);
  const [llmStatus, setLlmStatus] = useState(null);
  const [activeBranches, setActiveBranches] = useState([]);
  const [focusMemoryId, setFocusMemoryId] = useState(null);
  const [focusPlaybookId, setFocusPlaybookId] = useState(null);
  const [dryRun, setDryRun] = useState(false);
  const [backendOnline, setBackendOnline] = useState(null);
  const [previewFile, setPreviewFile] = useState(null);
  const [splitCitation, setSplitCitation] = useState(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState(null);
  const [latestTrace, setLatestTrace] = useState(null);
  const [mobileTab, setMobileTab] = useState("chat");
  const [showThreadsDesktop, setShowThreadsDesktop] = useState(true);
  const [showFilesDesktop, setShowFilesDesktop] = useState(true);
  const [showDevFlow, setShowDevFlow] = useState(false);
  const streamAbortRef = useRef(null);
  const openThreadSeqRef = useRef(0);
  const activeUploadsRef = useRef(0);

  const refreshPendingCount = useCallback(async () => {
    try {
      const res = await fetchDbApprovals("pending", 100);
      setPendingApprovalsCount((res.approvals || []).length);
    } catch {
      // ignore background count error
    }
  }, []);

  const refreshDbProfiles = useCallback(async () => {
    try {
      setDbProfiles(await fetchDbProfiles());
    } catch {
      // keep existing profiles if fetch fails
    }
  }, []);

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
      const list = sortThreadsByRecent(await fetchThreads());
      setThreads(list);
      return list;
    } catch (err) {
      setThreadsError(getErrorMessage(err, "Could not load chat history"));
      return [];
    } finally {
      setThreadsLoading(false);
    }
  }, []);

  const upsertThreadLocally = useCallback(
    ({ threadId, title, lastMessage, lastIntent, messageCount }) => {
      const nowIso = new Date().toISOString();
      setThreads((prev) => {
        const existing = prev.find((t) => t.thread_id === threadId);
        const updated = existing
          ? {
              ...existing,
              title: title || existing.title,
              last_message: lastMessage ?? existing.last_message,
              last_intent: lastIntent ?? existing.last_intent,
              message_count: messageCount ?? (existing.message_count || 0) + 2,
              updated_at: nowIso,
            }
          : {
              thread_id: threadId,
              title: title || "New Chat",
              last_message: lastMessage || "",
              last_intent: lastIntent || null,
              message_count: messageCount ?? 2,
              is_archived: false,
              created_at: nowIso,
              updated_at: nowIso,
            };
        return sortThreadsByRecent([
          updated,
          ...prev.filter((t) => t.thread_id !== threadId),
        ]);
      });
    },
    []
  );

  const openThread = useCallback(
    async (threadId) => {
      const seq = ++openThreadSeqRef.current;
      setActiveThreadId(threadId);
      setActiveView("chats");
      setLoadingThread(true);
      try {
        const data = await fetchThreadHistory(threadId);
        if (seq !== openThreadSeqRef.current) return;
        const mapped = (data.messages || []).map(mapMessage);
        setMessages(mapped);
        setActiveThreadTitle(data.thread?.title || "Chat");
        setActiveDbProfileId(data.thread?.db_profile_id || "local");
        setActiveThreadIncognito(Boolean(data.thread?.incognito));
        setActiveThreadLocalOnly(Boolean(data.thread?.local_only));
        setActiveBranches(data.branches || []);
        setMemoryCount(data.memory_message_count ?? (data.messages?.length || 0));
        setMemoryStats(data.memory || null);
        rememberFiles(threadId, data.files || []);

        if (mapped.some((m) => m.pending_approvals?.length > 0)) {
          fetchDbApprovals("all", 100)
            .then((res) => {
              if (seq !== openThreadSeqRef.current) return;
              const allApprovals = res.approvals || [];
              setPendingApprovalsCount(
                allApprovals.filter((a) => a.status === "pending").length
              );
              const byId = new Map(allApprovals.map((a) => [a.approval_id, a]));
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
        if (seq !== openThreadSeqRef.current) return;
        setMessages([]);
        setActiveThreadTitle("New Chat");
        setActiveDbProfileId("local");
        setActiveThreadIncognito(false);
        setActiveThreadLocalOnly(false);
        setActiveBranches([]);
        setMemoryCount(0);
        setMemoryStats(null);
      } finally {
        if (seq === openThreadSeqRef.current) setLoadingThread(false);
      }
    },
    [rememberFiles]
  );

  useEffect(() => {
    let cancelled = false;
    onAuthExpired(() => {
      if (!cancelled) setAuthUser(null);
    });

    fetchAuthConfig()
      .then(async (cfg) => {
        if (cancelled) return;
        const mode = cfg.auth_mode || "dev";
        setAuthMode(mode);
        try {
          const meData = await fetchCurrentUser();
          if (!cancelled) setAuthUser(meData.user || null);
        } catch {
          if (!cancelled) setAuthUser(null);
        } finally {
          if (!cancelled) setAuthReady(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAuthMode("dev");
          setAuthReady(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!authReady) return undefined;
    if (authMode === "required" && !authUser) return undefined;

    let cancelled = false;
    const savedThreadId = localStorage.getItem(ACTIVE_THREAD_KEY);

    checkHealth()
      .then(() => !cancelled && setBackendOnline(true))
      .catch(() => !cancelled && setBackendOnline(false));

    fetchDbApprovals("pending", 100)
      .then((res) => !cancelled && setPendingApprovalsCount((res.approvals || []).length))
      .catch(() => {});

    fetchDbProfiles()
      .then((list) => !cancelled && setDbProfiles(list))
      .catch(() => {});

    fetchLlmStatus()
      .then((info) => !cancelled && setLlmStatus(info))
      .catch(() => {});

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
        const sorted = sortThreadsByRecent(list);
        setThreads(sorted);
        setThreadsError("");
        if (savedThreadId && sorted.some((t) => t.thread_id === savedThreadId)) {
          await openThread(savedThreadId);
        }
      })
      .catch(
        (err) => !cancelled && setThreadsError(getErrorMessage(err, "Could not load chat history"))
      )
      .finally(() => !cancelled && setThreadsLoading(false));

    return () => {
      cancelled = true;
    };
  }, [authReady, authMode, authUser, openThread]);

  useEffect(() => {
    localStorage.setItem(ACTIVE_THREAD_KEY, activeThreadId);
  }, [activeThreadId]);

  useEffect(() => {
    try {
      localStorage.setItem(NAV_COLLAPSED_KEY, String(navCollapsed));
    } catch {
      // ignore storage errors
    }
  }, [navCollapsed]);

  const handleNewChat = useCallback(() => {
    if (sending) return;
    setActiveThreadId(createId());
    setActiveThreadTitle("New Chat");
    setMemoryCount(0);
    setMemoryStats(null);
    setMessages([]);
    setActiveDbProfileId("local");
    setActiveThreadIncognito(false);
    setActiveThreadLocalOnly(false);
    setActiveBranches([]);
    setActiveView("chats");
    setMobileTab("chat");
  }, [sending]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        handleNewChat();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleNewChat]);

  const handleLogout = useCallback(async () => {
    await logoutAccount();
    localStorage.removeItem(ACTIVE_THREAD_KEY);
    setAuthUser(null);
    setActiveThreadId(createId());
    setActiveThreadTitle("New Chat");
    setActiveDbProfileId("local");
    setActiveThreadIncognito(false);
    setActiveThreadLocalOnly(false);
    setActiveBranches([]);
    setDbProfiles([]);
    setPendingApprovalsCount(0);
    setPreviewFile(null);
    setSplitCitation(null);
    setMessages([]);
    setThreads([]);
    setFiles([]);
    toast("Signed out.", { tone: "info" });
  }, [toast]);

  const handleToggleLocalOnly = useCallback(async () => {
    const next = !activeThreadLocalOnly;
    setActiveThreadLocalOnly(next);
    if (messages.length > 0) {
      try {
        await setThreadPrivacy(activeThreadId, { local_only: next });
      } catch {
        // fallback persists on next turn
      }
    }
    toast(
      next
        ? "Privacy Shield locked to Local-Only (fails closed if Ollama/LM Studio is offline)."
        : "Switched back to default cloud LLM provider.",
      { tone: next ? "success" : "info" }
    );
  }, [activeThreadId, activeThreadLocalOnly, messages.length, toast]);

  const handleClearFocus = useCallback(() => setFocusMemoryId(null), []);
  const handleClearPlaybookFocus = useCallback(() => setFocusPlaybookId(null), []);

  const handleSaveAsPlaybook = useCallback(
    async (assistantMsg) => {
      const idx = messages.findIndex((m) => m.id === assistantMsg.id);
      let promptText = "";
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (messages[i].role === "user") {
          promptText = messages[i].content || "";
          break;
        }
      }
      if (!promptText.trim()) {
        toast("Could not locate the prompt for this turn.", { tone: "error" });
        return;
      }

      // Auto-extract common reusable placeholders (dates, relative date ranges, collection names)
      let tpl = promptText.trim();
      const inputSchema = [];
      const seen = new Set();
      const addVar = (name, label, type, defaultValue) => {
        if (seen.has(name)) return;
        seen.add(name);
        inputSchema.push({ name, label, type, default_value: defaultValue, required: true });
      };

      const isoDates = [...tpl.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)];
      if (isoDates.length >= 2) {
        tpl = tpl.replace(isoDates[0][0], "{{start_date}}").replace(isoDates[1][0], "{{end_date}}");
        addVar("start_date", "Start Date", "date", isoDates[0][1]);
        addVar("end_date", "End Date", "date", isoDates[1][1]);
      } else if (isoDates.length === 1) {
        tpl = tpl.replace(isoDates[0][0], "{{target_date}}");
        addVar("target_date", "Target Date", "date", isoDates[0][1]);
      }
      const relMatch = tpl.match(/\b(last\s+\d+\s+(?:day|week|month|year)s?)\b/i);
      if (relMatch) {
        tpl = tpl.replace(relMatch[0], "{{date_range}}");
        addVar("date_range", "Date Range", "text", relMatch[1]);
      }
      const collMatch = tpl.match(/(\b(?:collection|table)\s+)([a-zA-Z_][a-zA-Z0-9_]*)\b/i);
      if (collMatch) {
        tpl = tpl.replace(collMatch[0], `${collMatch[1]}{{collection_name}}`);
        addVar("collection_name", "Collection / Table", "text", collMatch[2]);
      }

      const requiredMcps = [
        ...new Set(
          (assistantMsg.plan_steps || [])
            .map((s) => String(s.tool || "").toLowerCase())
            .filter(Boolean)
            .map((t) => (t === "database" ? "mongodb" : t === "document" || t === "image" ? "tools" : t))
        ),
      ];

      try {
        const created = await createPlaybook({
          title: promptText.trim().slice(0, 60),
          description: `Saved from ${assistantMsg.plan_steps?.length || 0}-step workflow in "${activeThreadTitle}"`,
          prompt_template: tpl,
          input_schema: inputSchema,
          required_mcps: requiredMcps,
          default_db_profile_id: activeDbProfileId || "local",
          source_thread_id: activeThreadId,
          source_message_id: assistantMsg.id,
        });
        toast(`Saved playbook "${created.title}".`, {
          tone: "success",
          duration: 5000,
          action: {
            label: "Open",
            onClick: () => {
              setFocusPlaybookId(created.playbook_id);
              setActiveView("playbooks");
            },
          },
        });
      } catch (err) {
        toast(getErrorMessage(err, "Could not save playbook."), { tone: "error" });
      }
    },
    [activeDbProfileId, activeThreadId, activeThreadTitle, messages, toast]
  );

  const handleAuthSuccess = useCallback(
    (user) => {
      setAuthUser(user);
      setAuthOpen(false);
      toast(`Signed in as ${user?.name || user?.email}.`, { tone: "success" });
    },
    [toast]
  );

  const handleSelectThread = async (threadId) => {
    if (!sending && threadId !== activeThreadId) {
      await openThread(threadId);
    }
    setActiveView("chats");
    setMobileTab("chat");
  };

  const handleSelectDbProfile = useCallback(
    async (profileId) => {
      setActiveDbProfileId(profileId);
      if (messages.length > 0) {
        try {
          await setThreadDbProfile(activeThreadId, profileId);
        } catch (err) {
          toast(getErrorMessage(err, "Could not bind DB profile to chat."), { tone: "error" });
        }
      }
      toast(`Active database profile: ${profileId}`, { tone: "info" });
    },
    [activeThreadId, messages.length, toast]
  );

  const handleStop = useCallback(() => {
    streamAbortRef.current?.abort();
  }, []);

  const handleSend = async (text) => {
    const controller = new AbortController();
    streamAbortRef.current = controller;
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
      database: "Querying MongoDB...",
      sql: "Querying DuckDB / SQL...",
      memory: "Updating Long-Term Memory...",
      plan: "Planning multi-step execution...",
      chat: "Writing response...",
      unknown: "Thinking...",
    };

    try {
      const data = await streamChatMessage(text, activeThreadId, {
        signal: controller.signal,
        dbProfileId: activeDbProfileId,
        dryRun,
        incognito: activeThreadIncognito,
        localOnly: activeThreadLocalOnly,
        onStatus: ({ intent }) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, intent, streamStatus: statusLabels[intent] || "Thinking..." }
                : m
            )
          );
        },
        onPlanEvent: (eventName, evtData) => {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantMsgId) return m;
              if (eventName === "plan_created") {
                return { ...m, plan_steps: evtData.steps || [], plan_paused: false, streamStatus: "Running plan..." };
              }
              const steps = [...(m.plan_steps || [])];
              const idx = steps.findIndex((s) => s.id === evtData.step_id);
              if (idx !== -1) {
                if (eventName === "step_started") {
                  steps[idx] = { ...steps[idx], status: "running" };
                  return { ...m, plan_steps: steps, streamStatus: `Step ${evtData.step_id}: ${evtData.tool}...` };
                }
                if (eventName === "step_completed") {
                  steps[idx] = { ...steps[idx], status: "completed", summary: evtData.summary || "" };
                } else if (eventName === "step_failed") {
                  steps[idx] = { ...steps[idx], status: "failed", summary: evtData.error || "Failed" };
                } else if (eventName === "step_waiting_hitl") {
                  steps[idx] = { ...steps[idx], status: "waiting_hitl", summary: evtData.message || "" };
                  return { ...m, plan_steps: steps, plan_paused: true };
                }
              }
              return { ...m, plan_steps: steps };
            })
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

      if (data?.aborted) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: m.content || "_Generation stopped._",
                  isStreaming: false,
                  isStopped: true,
                }
              : m
          )
        );
        return;
      }

      setBackendOnline(true);
      if (data) {
        const finalContent = data.response || "Done.";
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id === userMsgId && data.user_message_id) {
              return { ...m, id: data.user_message_id };
            }
            if (m.id === assistantMsgId) {
              return {
                ...mapMessage({
                  message_id: data.assistant_message_id || assistantMsgId,
                  role: "assistant",
                  content: finalContent || m.content || "Done.",
                  ...data,
                }),
                isStreaming: false,
              };
            }
            return m;
          })
        );
        if (data.thread_title) setActiveThreadTitle(data.thread_title);
        if (data.trace) setLatestTrace(data.trace);
        const mem = data.debug_flow?.memory;
        if (mem) {
          setMemoryStats(mem);
          if (mem.total_messages != null) setMemoryCount(mem.total_messages);
          else setMemoryCount((prev) => prev + 2);
        } else {
          setMemoryCount((prev) => prev + 2);
        }

        // Optimistic local thread upsert instead of refetching the full thread list
        upsertThreadLocally({
          threadId: activeThreadId,
          title: data.thread_title || text.slice(0, 50),
          lastMessage: finalContent.replace(/\s+/g, " ").trim().slice(0, 220),
          lastIntent: data.intent,
          messageCount: mem?.total_messages,
        });

        if (data.pending_approvals?.length > 0) {
          refreshPendingCount();
          toast("MongoDB write queued for HITL approval.", { tone: "warning" });
        }
        if (data.memory_saved?.memory_id) {
          const savedId = data.memory_saved.memory_id;
          toast("Saved pinned memory.", {
            tone: "success",
            duration: 5000,
            action: {
              label: "View",
              onClick: () => {
                setFocusMemoryId(savedId);
                setActiveView("memory");
              },
            },
          });
        }
        if (data.file_id) {
          await loadFiles();
          toast(`Created ${data.display_name || data.file_name || "file"}.`, { tone: "success" });
        }
      }
    } catch (err) {
      if (err?.name === "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: m.content || "_Generation stopped._",
                  isStreaming: false,
                  isStopped: true,
                }
              : m
          )
        );
        return;
      }
      const errMsg = getErrorMessage(err, "Unable to reach ChatGun server.");
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: `Error: ${errMsg}`,
                isError: true,
                isStreaming: false,
              }
            : m
        )
      );
      toast(errMsg, { tone: "error" });
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setSending(false);
    }
  };

  const handleResumePlan = useCallback(async (pausedMsgId) => {
    if (sending) return;
    const pausedMsg =
      messages.find((m) => m.id === pausedMsgId) ||
      messages.find((m) => m.plan_paused);
    const seedSteps = (pausedMsg?.plan_steps || []).map((s) => ({ ...s }));
    const assistantMsgId = createId();
    const controller = new AbortController();
    streamAbortRef.current = controller;
    setMessages((prev) => [
      ...prev.map((m) => (m.plan_paused ? { ...m, plan_paused: false } : m)),
      {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        intent: "plan",
        plan_steps: seedSteps,
        plan_paused: false,
        isStreaming: true,
        streamStatus: "Resuming paused plan...",
      },
    ]);
    setSending(true);
    try {
      const data = await streamChatMessage("Resume plan", activeThreadId, {
        dbProfileId: activeDbProfileId,
        dryRun,
        incognito: activeThreadIncognito,
        localOnly: activeThreadLocalOnly,
        resumePlan: true,
        approvalOutcome: "Human approval resolved in UI.",
        signal: controller.signal,
        onPlanEvent: (eventName, evtData) => {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantMsgId) return m;
              const steps = [...(m.plan_steps || [])];
              const idx = steps.findIndex((s) => s.id === evtData.step_id);
              if (idx !== -1) {
                if (eventName === "step_started") steps[idx] = { ...steps[idx], status: "running" };
                else if (eventName === "step_completed") steps[idx] = { ...steps[idx], status: "completed", summary: evtData.summary || "" };
                else if (eventName === "step_failed") steps[idx] = { ...steps[idx], status: "failed", summary: evtData.error || "Failed" };
                else if (eventName === "step_waiting_hitl") steps[idx] = { ...steps[idx], status: "waiting_hitl", summary: evtData.message || "" };
              }
              return { ...m, plan_steps: steps, plan_paused: eventName === "step_waiting_hitl" ? true : m.plan_paused };
            })
          );
        },
        onToken: (tokenText) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + tokenText } : m
            )
          );
        },
      });
      if (data?.aborted) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: m.content || "_Resume stopped._", isStreaming: false, isStopped: true }
              : m
          )
        );
        return;
      }
      if (data) {
        const finalContent = data.response || "Done.";
        const mem = data.debug_flow?.memory || null;
        if (mem) {
          setMemoryCount(mem.total_messages ?? memoryCount);
          setMemoryStats(mem);
        }
        if (data.trace) setLatestTrace(data.trace);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...mapMessage({
                    ...data,
                    message_id: data.assistant_message_id || assistantMsgId,
                    role: "assistant",
                    content: data.response || m.content || finalContent,
                  }),
                  isStreaming: false,
                }
              : m
          )
        );
        upsertThreadLocally(activeThreadId, {
          title: activeThreadTitle,
          lastMessage: finalContent.replace(/\s+/g, " ").trim().slice(0, 220),
          lastIntent: data.intent,
          messageCount: mem?.total_messages,
        });
        if (data.pending_approvals?.length > 0) {
          refreshPendingCount();
          toast("Write action queued for HITL approval.", { tone: "warning" });
        }
        if (data.file_id) {
          await loadFiles();
          toast(`Created ${data.display_name || data.file_name || "file"}.`, { tone: "success" });
        }
      }
    } catch (err) {
      if (err?.name === "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: m.content || "_Resume stopped._", isStreaming: false, isStopped: true }
              : m
          )
        );
        return;
      }
      toast(getErrorMessage(err, "Could not resume plan."), { tone: "error" });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId ? { ...m, isStreaming: false, isError: true, content: getErrorMessage(err, "Resume failed.") } : m
        )
      );
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setSending(false);
    }
  }, [
    activeDbProfileId,
    activeThreadId,
    activeThreadIncognito,
    activeThreadLocalOnly,
    activeThreadTitle,
    dryRun,
    loadFiles,
    memoryCount,
    messages,
    refreshPendingCount,
    sending,
    toast,
    upsertThreadLocally,
  ]);

  const handleRegenerate = async (assistantMsgId) => {
    if (sending) return;
    const idx = messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    let prompt = "";
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (messages[i].role === "user") {
        prompt = messages[i].content;
        break;
      }
    }
    if (!prompt.trim()) return;
    await handleSend(prompt);
  };

  const handleEditResend = async (_userMsgId, newText) => {
    if (sending || !newText.trim()) return;
    await handleSend(newText.trim());
  };

  const handleForkMessage = useCallback(
    async (messageId) => {
      if (sending || !messageId) return;
      try {
        const res = await forkThread(activeThreadId, messageId);
        const newThread = res.thread;
        setActiveThreadId(newThread.thread_id);
        setActiveThreadTitle(newThread.title);
        setActiveDbProfileId(newThread.db_profile_id || "local");
        setActiveThreadIncognito(Boolean(newThread.incognito));
        setMessages((res.messages || []).map(mapMessage));
        setActiveBranches(res.branches || []);
        setMemoryCount(res.messages?.length || 0);
        setThreads((prev) => {
          const updatedSource = prev.map((t) =>
            t.thread_id === activeThreadId
              ? { ...t, branch_label: t.branch_label || "Branch 1", branch_group_id: newThread.branch_group_id }
              : t
          );
          return sortThreadsByRecent([newThread, ...updatedSource]);
        });
        toast(`Forked ${newThread.branch_label || "new branch"}.`, { tone: "success" });
      } catch (err) {
        toast(getErrorMessage(err, "Could not fork conversation."), { tone: "error" });
      }
    },
    [activeThreadId, sending, toast]
  );

  const runSingleQueueUpload = useCallback(
    async (item) => {
      setUploadQueue((prev) =>
        prev.map((q) =>
          q.id === item.id ? { ...q, status: "uploading", progress: 0, error: "" } : q
        )
      );
      try {
        const res = await uploadFileForRag(item.file, activeThreadId, {
          onProgress: (pct) => {
            setUploadQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? { ...q, status: pct >= 99 ? "indexing" : "uploading", progress: pct }
                  : q
              )
            );
          },
        });
        chatFiles.remember(activeThreadId, res.attached || []);
        upsertThreadLocally({ threadId: activeThreadId, title: activeThreadTitle });
        setUploadQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: res.reused ? "reused" : "done",
                  progress: 100,
                  chunks: res.file?.rag_chunks || 0,
                }
              : q
          )
        );
        toast(
          res.reused
            ? `${item.name} reused from library (duplicate content).`
            : res.file?.rag_tables?.length
              ? `Registered ${item.name} into DuckDB (${res.file.rag_tables.length} table(s)).`
              : `Indexed ${item.name} (${res.file?.rag_chunks || 0} chunks).`,
          { tone: "success" }
        );
      } catch (err) {
        const errMsg = getErrorMessage(err, "Upload failed.");
        setUploadQueue((prev) =>
          prev.map((q) =>
            q.id === item.id ? { ...q, status: "error", error: errMsg } : q
          )
        );
        toast(`${item.name}: ${errMsg}`, { tone: "error" });
      }
    },
    [activeThreadId, activeThreadTitle, chatFiles, toast, upsertThreadLocally]
  );

  const handleUploadFiles = async (fileList) => {
    const items = Array.from(fileList || []).map((file) => ({
      id: createId(),
      file,
      name: file.name,
      size: file.size,
      status: "queued",
      progress: 0,
      chunks: 0,
      error: "",
    }));
    if (!items.length) return;
    setUploadQueue((prev) => [...prev, ...items]);
    activeUploadsRef.current += 1;
    setUploading(true);
    try {
      for (const item of items) {
        await runSingleQueueUpload(item);
      }
      await loadFiles();
    } finally {
      activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
      setUploading(activeUploadsRef.current > 0);
    }
  };

  const handleRetryUpload = async (itemId) => {
    const target = uploadQueue.find((q) => q.id === itemId);
    if (!target) return;
    activeUploadsRef.current += 1;
    setUploading(true);
    try {
      await runSingleQueueUpload(target);
      await loadFiles();
    } finally {
      activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
      setUploading(activeUploadsRef.current > 0);
    }
  };

  const handleClearUploadQueue = () => {
    setUploadQueue((prev) =>
      prev.filter((q) => q.status === "queued" || q.status === "uploading" || q.status === "indexing")
    );
  };

  const handleReindexFile = async (fileId) => {
    const res = await reindexFile(fileId);
    await loadFiles();
    toast(
      `Re-indexed ${res.file?.display_name || res.file?.filename} (${res.indexed?.chunks || 0} chunks).`,
      { tone: "success" }
    );
  };

  const handleUploadFile = async (file) => handleUploadFiles([file]);

  const handleAttach = async (fileIds) => {
    await chatFiles.attach(fileIds);
    await loadThreads();
    toast("Attached PDF(s) to this chat.", { tone: "success" });
  };

  const handleRenameThread = async (threadId, title) => {
    const updated = await renameThread(threadId, title);
    setThreads((prev) =>
      prev.map((t) => (t.thread_id === threadId ? { ...t, title: updated.title } : t))
    );
    if (threadId === activeThreadId) setActiveThreadTitle(updated.title);
    toast("Chat renamed.", { tone: "success" });
  };

  const handleDeleteThread = async (threadId) => {
    await deleteThread(threadId);
    const remaining = threads.filter((t) => t.thread_id !== threadId);
    setThreads(remaining);
    setActiveBranches((prev) => prev.filter((b) => b.thread_id !== threadId));
    if (threadId === activeThreadId) {
      if (remaining.length > 0) await openThread(remaining[0].thread_id);
      else handleNewChat();
    }
    toast("Chat deleted.", { tone: "info" });
  };

  const handleDeleteFile = async (fileId) => {
    await deleteGeneratedFile(fileId);
    setFiles((prev) => prev.filter((item) => item.file_id !== fileId));
    rememberFiles(
      activeThreadId,
      chatFiles.attached.filter((item) => item.file_id !== fileId)
    );
    if (previewFile?.file_id === fileId) setPreviewFile(null);
    if (splitCitation?.file?.file_id === fileId) setSplitCitation(null);
    toast("File deleted.", { tone: "info" });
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

  const actorLabel = authUser?.email || authUser?.name || "ui-user";

  const handleApproveDbWrite = useCallback(
    async (approvalId, { confirmId, note }) => {
      const res = await approveDbWrite(approvalId, { confirmId, note });
      patchApprovalInMessages(approvalId, {
        status: res.status || "executed",
        decided_by: res.approval?.decided_by || `ui:${actorLabel}`,
        decision_note: note || "",
        has_snapshot: Boolean(res.has_snapshot),
        result: res.result ?? res,
      });
      refreshPendingCount();
      toast("Approved & executed write action.", { tone: "success" });
      return res;
    },
    [actorLabel, patchApprovalInMessages, refreshPendingCount, toast]
  );

  const handleRejectDbWrite = useCallback(
    async (approvalId, note) => {
      const res = await rejectDbWrite(approvalId, note);
      patchApprovalInMessages(approvalId, {
        status: res.approval?.status || res.status || "rejected",
        decided_by: res.approval?.decided_by || `ui:${actorLabel}`,
        decision_note: res.approval?.decision_note || note || "",
      });
      refreshPendingCount();
      toast("Rejected pending write action.", { tone: "info" });
      return res;
    },
    [actorLabel, patchApprovalInMessages, refreshPendingCount, toast]
  );

  const handlePinWidget = useCallback(
    async (payload) => {
      try {
        await pinDashboardWidget(payload);
        toast("Pinned widget to Dashboards.", {
          tone: "success",
          duration: 5000,
          action: { label: "View", onClick: () => setActiveView("dashboards") },
        });
      } catch (err) {
        toast(getErrorMessage(err, "Could not pin widget."), { tone: "error" });
      }
    },
    [toast]
  );

  const handleConvertBlockToDoc = useCallback(
    async (block, format) => {
      const sample = JSON.stringify((block.rows || []).slice(0, 20));
      await handleSend(
        `Create a ${format.toUpperCase()} report titled "${block.title || "Query Report"}" summarizing these results (include key totals, highlights, and a clean table):\n\n${sample}`
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sending, activeThreadId, activeDbProfileId, dryRun, activeThreadIncognito]
  );

  const handleOpenMemory = useCallback((memoryId) => {
    setFocusMemoryId(memoryId || null);
    setActiveView("memory");
  }, []);

  const handleCitationClick = useCallback((src) => {
    if (!src?.file_id) return;
    const match = files.find((f) => f.file_id === src.file_id);
    const filename = src.filename || match?.filename || "document.pdf";
    const inferredType =
      src.file_type ||
      match?.file_type ||
      (filename.toLowerCase().endsWith(".pdf") ? "pdf" : "txt");
    setPreviewFile({
      ...(match || {}),
      file_id: src.file_id,
      filename,
      display_name: match?.display_name || filename,
      file_type: inferredType,
      page: src.page || 1,
      excerpt: src.excerpt || "",
      char_start: src.char_start ?? null,
      char_end: src.char_end ?? null,
      line_start: src.line_start ?? null,
      line_end: src.line_end ?? null,
    });
  }, [files]);

  const handlePinSplitView = useCallback((fileObj) => {
    setPreviewFile(null);
    setSplitCitation(fileObj);
    setShowFilesDesktop(false);
  }, []);

  const handleJumpToMessage = useCallback(
    async (threadId, messageId) => {
      setActiveView("chats");
      setMobileTab("chat");
      if (threadId && threadId !== activeThreadId) {
        await openThread(threadId);
      }
      if (messageId) {
        setHighlightedMessageId(messageId);
        window.setTimeout(() => {
          setHighlightedMessageId((curr) => (curr === messageId ? null : curr));
        }, 3200);
      }
    },
    [activeThreadId, openThread]
  );

  const handleToggleIncognito = useCallback(async () => {
    const next = !activeThreadIncognito;
    setActiveThreadIncognito(next);
    if (messages.length > 0) {
      try {
        await setThreadIncognito(activeThreadId, next);
      } catch (err) {
        setActiveThreadIncognito(!next);
        toast(getErrorMessage(err, "Could not update Incognito mode."), { tone: "error" });
        return;
      }
    }
    toast(
      next
        ? "Incognito ON — Long-Term Memory disabled for this chat."
        : "Memory ON for this chat.",
      { tone: "info" }
    );
  }, [activeThreadId, activeThreadIncognito, messages.length, toast]);

  const handleDeleteMemoryFromChat = useCallback(
    async (mem) => {
      await deleteMemory(mem.memory_id);
      toast("Memory deleted.", {
        tone: "info",
        duration: 6000,
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              await createMemory({
                content: mem.content,
                type: mem.type,
                scope: mem.scope,
                sensitivity: mem.sensitivity,
                tags: mem.tags || [],
                pinned: Boolean(mem.pinned),
                confidence: mem.confidence ?? 0.8,
              });
              toast("Memory restored.", { tone: "success" });
            } catch (err) {
              toast(getErrorMessage(err, "Could not restore memory."), { tone: "error" });
            }
          },
        },
      });
    },
    [toast]
  );

  const handleRollbackDbWrite = useCallback(
    async (approvalId) => {
      const res = await rollbackDbWrite(approvalId);
      patchApprovalInMessages(approvalId, {
        rolled_back_at: new Date().toISOString(),
        result: res.result ?? res,
      });
      toast("Rolled back write from pre-mutation snapshot.", { tone: "success" });
      return res;
    },
    [patchApprovalInMessages, toast]
  );

  const commands = useMemo(
    () => [
      {
        id: "new-chat",
        label: "New Chat",
        group: "Actions",
        shortcut: "Ctrl+Shift+N",
        action: handleNewChat,
      },
      {
        id: "view-chats",
        label: "Go to Chats",
        group: "Navigation",
        action: () => setActiveView("chats"),
      },
      {
        id: "view-dashboards",
        label: "Go to Pinned Dashboards",
        group: "Navigation",
        keywords: "charts tables widgets",
        action: () => setActiveView("dashboards"),
      },
      {
        id: "view-approvals",
        label: `Go to Approvals Inbox (${pendingApprovalsCount} pending)`,
        group: "Navigation",
        action: () => setActiveView("approvals"),
      },
      {
        id: "view-memory",
        label: "Go to Memory Manager",
        group: "Navigation",
        action: () => setActiveView("memory"),
      },
      {
        id: "toggle-incognito",
        label: activeThreadIncognito ? "Disable Incognito (Memory ON)" : "Enable Incognito (No Memory)",
        group: "Memory",
        keywords: "private incognito ltm",
        action: handleToggleIncognito,
      },
      {
        id: "view-playbooks",
        label: "Go to Playbooks (Phase 5)",
        group: "Navigation",
        action: () => setActiveView("playbooks"),
      },
      {
        id: "view-mcp",
        label: "Go to MCP Server Registry",
        group: "Navigation",
        action: () => setActiveView("mcp"),
      },
      {
        id: "view-settings",
        label: "Go to Settings",
        group: "Navigation",
        action: () => setActiveView("settings"),
      },
      {
        id: "toggle-files",
        label: showFilesDesktop ? "Hide Files Panel" : "Show Files Panel",
        group: "Workspace",
        action: () => setShowFilesDesktop((prev) => !prev),
      },
      {
        id: "theme-light",
        label: "Theme: Light",
        group: "Appearance",
        action: () => setTheme("light"),
      },
      {
        id: "theme-dark",
        label: "Theme: Dark",
        group: "Appearance",
        action: () => setTheme("dark"),
      },
      {
        id: "theme-system",
        label: "Theme: System",
        group: "Appearance",
        action: () => setTheme("system"),
      },
      {
        id: "db-local",
        label: "Database Profile: Local MongoDB (Active)",
        group: "Database",
        keywords: "atlas mongo",
        action: () => setActiveView("settings"),
      },
      ...threads.slice(0, 8).map((t) => ({
        id: `thread-${t.thread_id}`,
        label: t.title,
        group: "Recent Chats",
        action: () => handleSelectThread(t.thread_id),
      })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handleNewChat, pendingApprovalsCount, showFilesDesktop, setTheme, threads, activeThreadIncognito, handleToggleIncognito]
  );

  const statusVariant =
    backendOnline === true ? "online" : backendOnline === false ? "offline" : "connecting";
  const statusLabel =
    backendOnline === true
      ? "Connected"
      : backendOnline === false
        ? "Offline"
        : "Connecting...";

  return (
    <div className="flex h-screen overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {/* Collapsible Left Navigation Rail (Desktop / Tablet) */}
      <AppNavRail
        activeView={activeView}
        onSelectView={setActiveView}
        collapsed={navCollapsed}
        onToggleCollapse={() => setNavCollapsed((prev) => !prev)}
        pendingApprovalsCount={pendingApprovalsCount}
        theme={theme}
        onCycleTheme={cycleTheme}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 dark:border-slate-800 dark:bg-slate-900 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            {activeView === "chats" && (
              <button
                type="button"
                onClick={() => setShowThreadsDesktop((prev) => !prev)}
                title={showThreadsDesktop ? "Hide chat history" : "Show chat history"}
                aria-label={showThreadsDesktop ? "Hide chat history" : "Show chat history"}
                className="hidden rounded-lg border border-slate-200 p-1.5 text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 lg:inline-flex cursor-pointer"
              >
                <SidebarIcon />
              </button>
            )}

            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white dark:bg-slate-100 dark:text-slate-900 md:hidden">
              C
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {activeView === "chats"
                    ? activeThreadTitle || "New Chat"
                    : activeView.charAt(0).toUpperCase() + activeView.slice(1)}
                </h1>
                <StatusBadge variant={statusVariant} dot className="hidden sm:inline-flex">
                  {statusLabel}
                </StatusBadge>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {activeView === "chats" && (
              <DbProfileSwitcher
                profiles={dbProfiles}
                activeProfileId={activeDbProfileId}
                authUser={authUser}
                onSelectProfile={handleSelectDbProfile}
                onProfilesChanged={refreshDbProfiles}
                toast={toast}
              />
            )}

            {/* Mobile view tabs */}
            <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800 lg:hidden">
              {[
                ["threads", "Chats"],
                ["chat", "Chat"],
                ["files", "Files"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setActiveView("chats");
                    setMobileTab(id);
                  }}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                    activeView === "chats" && mobileTab === id
                      ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-slate-100"
                      : "text-slate-600 dark:text-slate-400"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setActiveView("memory")}
              aria-label="Open memory manager"
              className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 md:hidden cursor-pointer"
            >
              <BrainIcon className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setActiveView("approvals")}
              aria-label="Open approvals inbox"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 md:hidden cursor-pointer"
            >
              <ShieldIcon className="h-3.5 w-3.5" />
              {pendingApprovalsCount > 0 && (
                <span className="rounded-full bg-rose-600 px-1.5 text-[10px] font-bold text-white">
                  {pendingApprovalsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
              className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 sm:inline-flex cursor-pointer"
            >
              <CommandIcon className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Search</span>
              <kbd className="rounded border border-slate-200 bg-white px-1 font-mono text-[10px] text-slate-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-400">
                Ctrl+K
              </kbd>
            </button>

            <button
              type="button"
              onClick={handleNewChat}
              disabled={sending}
              aria-label="New chat"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <PlusIcon />
              <span className="hidden sm:inline">New Chat</span>
            </button>

            {activeView === "chats" && (
              <button
                type="button"
                onClick={() => {
                  setShowFilesDesktop((prev) => {
                    const next = !prev;
                    if (next) setSplitCitation(null);
                    return next;
                  });
                }}
                className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 lg:inline-flex cursor-pointer"
              >
                {showFilesDesktop ? "Hide Files" : `Files (${files.length})`}
              </button>
            )}
          </div>
        </header>

        <main className="flex min-h-0 flex-1 overflow-hidden">
          {activeView === "chats" ? (
            <>
              <section
                className={`w-full shrink-0 border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:w-72 ${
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
                  uploading={uploading}
                  onSend={handleSend}
                  onStop={handleStop}
                  onRegenerate={handleRegenerate}
                  onEditResend={handleEditResend}
                  onForkMessage={handleForkMessage}
                  onSavePlaybook={handleSaveAsPlaybook}
                  onUploadFile={handleUploadFile}
                  onUploadFiles={handleUploadFiles}
                  uploadQueue={uploadQueue}
                  onRetryUpload={handleRetryUpload}
                  onClearUploadQueue={handleClearUploadQueue}
                  attachedFiles={chatFiles.attached}
                  onDetachFile={chatFiles.detach}
                  onOpenLibrary={() => setLibraryOpen(true)}
                  onPreviewFile={setPreviewFile}
                  onApproveDbWrite={handleApproveDbWrite}
                  onRejectDbWrite={handleRejectDbWrite}
                  onRollbackDbWrite={handleRollbackDbWrite}
                  dryRun={dryRun}
                  onToggleDryRun={() => setDryRun((prev) => !prev)}
                  incognito={activeThreadIncognito}
                  onToggleIncognito={handleToggleIncognito}
                  localOnly={activeThreadLocalOnly}
                  llmStatus={llmStatus}
                  onToggleLocalOnly={handleToggleLocalOnly}
                  onOpenMemory={handleOpenMemory}
                  onDeleteMemory={handleDeleteMemoryFromChat}
                  onCitationClick={handleCitationClick}
                  onResumePlan={handleResumePlan}
                  onPinWidget={handlePinWidget}
                  onConvertBlockToDoc={handleConvertBlockToDoc}
                  highlightedMessageId={highlightedMessageId}
                  branches={activeBranches}
                  activeThreadId={activeThreadId}
                  onSwitchBranch={handleSelectThread}
                />
              </section>

              {splitCitation && (
                <section className="hidden w-[44%] min-w-[360px] max-w-2xl shrink-0 flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:flex">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
                    <div className="flex min-w-0 items-center gap-2">
                      <ColumnsIcon className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                        {splitCitation.display_name || splitCitation.filename}
                      </span>
                      {splitCitation.page && (
                        <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                          p. {splitCitation.page}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewFile(splitCitation);
                          setSplitCitation(null);
                        }}
                        className="rounded-md border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Expand
                      </button>
                      <button
                        type="button"
                        onClick={() => setSplitCitation(null)}
                        aria-label="Close split PDF viewer"
                        className="rounded-md p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <CloseIcon className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="min-h-0 flex-1">
                    <PdfCitationViewer
                      key={`split-${splitCitation.file_id}-${splitCitation.page || 1}-${splitCitation.char_start ?? ""}`}
                      fileId={splitCitation.file_id}
                      initialPage={splitCitation.page || 1}
                      highlightText={splitCitation.excerpt || ""}
                      charStart={splitCitation.char_start}
                      charEnd={splitCitation.char_end}
                      compact
                    />
                  </div>
                </section>
              )}

              <section
                className={`w-full shrink-0 border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:w-88 xl:w-96 ${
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
                  onReindex={handleReindexFile}
                  onJumpToMessage={handleJumpToMessage}
                  onOpenSourceFile={handleCitationClick}
                  onOpenMemory={handleOpenMemory}
                />
              </section>
            </>
          ) : activeView === "dashboards" ? (
            <section className="min-w-0 flex-1">
              <DashboardsPage onBackToChats={() => setActiveView("chats")} />
            </section>
          ) : activeView === "approvals" ? (
            <section className="min-w-0 flex-1">
              <ApprovalsView
                onApprove={handleApproveDbWrite}
                onReject={handleRejectDbWrite}
                onRollback={handleRollbackDbWrite}
                onCountChange={setPendingApprovalsCount}
              />
            </section>
          ) : activeView === "memory" ? (
            <section className="min-w-0 flex-1">
              <MemoryPage
                dbProfiles={dbProfiles}
                focusMemoryId={focusMemoryId}
                onClearFocus={handleClearFocus}
              />
            </section>
          ) : activeView === "playbooks" ? (
            <section className="min-w-0 flex-1">
              <PlaybooksPage
                dbProfiles={dbProfiles}
                focusPlaybookId={focusPlaybookId}
                onClearFocus={handleClearPlaybookFocus}
                onOpenThread={(tid) => openThread(tid)}
              />
            </section>
          ) : activeView === "mcp" ? (
            <section className="min-w-0 flex-1">
              <McpRegistryPage />
            </section>
          ) : activeView === "settings" ? (
            <section className="min-w-0 flex-1">
              <SettingsView
                theme={theme}
                onSetTheme={setTheme}
                backendOnline={backendOnline}
                authMode={authMode}
                authUser={authUser}
                onOpenAuth={() => setAuthOpen(true)}
                onLogout={handleLogout}
              />
            </section>
          ) : (
            <section className="min-w-0 flex-1">
              <UpcomingView
                viewId={activeView}
                onBackToChats={() => setActiveView("chats")}
              />
            </section>
          )}
        </main>

        {(import.meta.env.DEV || authUser?.role === "admin") && (
          <DevFlowPanel
            activeThreadId={activeThreadId}
            mongoMessageCount={messages.length}
            memoryStats={memoryStats}
            filesCount={files.length}
            latestTrace={latestTrace}
            open={showDevFlow}
            onToggle={() => setShowDevFlow((prev) => !prev)}
          />
        )}
      </div>

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onPinSplitView={handlePinSplitView}
        onJumpToMessage={handleJumpToMessage}
        onOpenSourceFile={handleCitationClick}
        onOpenMemory={handleOpenMemory}
      />

      {libraryOpen && (
        <LibraryPicker
          files={files}
          attached={chatFiles.attached}
          onAttach={handleAttach}
          onClose={() => setLibraryOpen(false)}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        commands={commands}
        onClose={() => setPaletteOpen(false)}
      />

      {authReady && (authOpen || (authMode === "required" && !authUser)) && (
        <AuthModal
          required={authMode === "required" && !authUser}
          onSuccess={handleAuthSuccess}
          onClose={() => setAuthOpen(false)}
        />
      )}
    </div>
  );
}
