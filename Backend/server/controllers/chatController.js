import ai from "../services/aiService.js";
import { finishTurn, toIntent } from "../services/chatService.js";
import { resolveProfileForInternal } from "../services/dbProfileService.js";
import { listAttached } from "../services/fileService.js";
import {
  findMemoriesForForget,
  formatForgetResponse,
  getMemorySettings,
  getPinnedForContext,
  runBackgroundExtraction,
  saveExplicitMemory,
} from "../services/memoryService.js";
import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import { ensureThread } from "../services/threadService.js";
import { HttpError } from "../utils/httpError.js";
import { openSse, readSse, sendSse } from "../utils/sse.js";

// POST /api/chat/stream
export async function streamChat(req, res) {
  const isResume = Boolean(req.body?.resume_plan);
  const { userId } = req;
  const message = isResume
    ? "Resume plan"
    : String(req.body?.message || "").trim();
  if (!isResume && (!message || message.length > 10000)) {
    throw new HttpError(400, "message must be between 1 and 10000 characters");
  }
  const thread = await ensureThread(userId, req.body?.thread_id);
  const requestedProfile = String(req.body?.db_profile_id || "").trim().toLowerCase();
  const profileId = requestedProfile || thread.dbProfileId || "local";
  const incognito = Boolean(thread.incognito || req.body?.incognito === true);
  const requestedLocalOnly = req.body?.local_only === true;
  const requestedProvider = String(req.body?.llm_provider || thread.llmProvider || "").trim().toLowerCase();

  const [dbProfile, files, prevAssistant] = await Promise.all([
    resolveProfileForInternal(userId, profileId),
    listAttached(userId, thread.threadId),
    incognito
      ? Promise.resolve(null)
      : Message.findOne({ userId, threadId: thread.threadId, role: "assistant" })
          .sort({ createdAt: -1 })
          .select("content"),
  ]);

  const localOnly = Boolean(
    thread.localOnly ||
      requestedLocalOnly ||
      dbProfile?.policy === "local_only"
  );
  // Cloud LLM routes must NEVER receive local_only memories!
  const allowLocalOnlyMemories = localOnly;
  const pinnedMemories = incognito
    ? []
    : await getPinnedForContext(userId, profileId, thread.threadId, {
        includeLocalOnly: allowLocalOnlyMemories,
      });

  if (requestedProfile && requestedProfile !== thread.dbProfileId) {
    await Thread.updateOne(
      { userId, threadId: thread.threadId },
      { $set: { dbProfileId: profileId } }
    );
  }
  if (req.body?.incognito === true && !thread.incognito) {
    await Thread.updateOne(
      { userId, threadId: thread.threadId },
      { $set: { incognito: true } }
    );
  }
  if (requestedLocalOnly && !thread.localOnly) {
    await Thread.updateOne(
      { userId, threadId: thread.threadId },
      { $set: { localOnly: true } }
    );
  }

  const upstream = await ai.post(
    "/chat/stream",
    {
      message,
      thread_id: thread.threadId,
      user_id: userId,
      files: files.map((f) => ({ id: f.fileId, name: f.filename })),
      db_profile_id: profileId,
      db_profile: dbProfile,
      dry_run: Boolean(req.body?.dry_run),
      incognito,
      pinned_memories: pinnedMemories,
      allow_local_only_memories: allowLocalOnlyMemories,
      local_only: localOnly,
      llm_provider: requestedProvider,
      resume_plan: isResume,
      approval_outcome: String(req.body?.approval_outcome || ""),
    },
    { responseType: "stream" }
  );
  openSse(res);
  res.on("close", () => {
    if (!res.writableEnded) upstream.data.destroy(); // user left: stop generating
  });

  let extractionJob = null;

  try {
    for await (const { event, data } of readSse(upstream.data)) {
      if (event === "done") {
        let responseOverride = null;
        let memorySaved = null;
        let forgetCandidates = [];
        const memAction = data.memory_action || null;

        if (memAction?.action === "remember") {
          if (incognito) {
            responseOverride =
              "**Incognito (No-Memory) mode** is enabled for this chat, so I did not save that memory.";
            sendSse(res, "token", { text: `\n\n${responseOverride}` });
          } else {
            try {
              const saved = await saveExplicitMemory(userId, {
                ...memAction,
                source_thread_id: thread.threadId,
              });
              memorySaved = saved.memory;
              if (saved.duplicate) {
                responseOverride = `That memory is already saved and pinned (**${saved.memory.type}**, scope: \`${saved.memory.scope}\`):\n> ${saved.memory.content}`;
                sendSse(res, "token", { text: "\n\n*(Matched an existing memory — kept pinned without duplicating.)*" });
              }
            } catch (err) {
              responseOverride = err.message || "Could not save that memory.";
              sendSse(res, "token", { text: `\n\n**Blocked:** ${responseOverride}` });
            }
          }
        } else if (memAction?.action === "forget") {
          forgetCandidates = await findMemoriesForForget(userId, memAction.query);
          responseOverride = formatForgetResponse(memAction.query, forgetCandidates);
          sendSse(res, "token", { text: responseOverride });
        }

        const payload = await finishTurn({
          userId,
          thread,
          message,
          done: data,
          responseOverride,
          memorySaved,
          forgetCandidates,
          isResume,
        });
        sendSse(res, "done", payload);

        if (!isResume && !incognito && !localOnly && !memAction && data.route !== "memory" && message.length >= 8) {
          const settings = await getMemorySettings(userId).catch(() => ({ auto_extract: true }));
          if (settings.auto_extract) {
            extractionJob = {
              userId,
              threadId: thread.threadId,
              dbProfileId: profileId,
              userMessage: message,
              assistantMessage: payload.response,
              previousAssistantMessage: prevAssistant?.content || "",
              intent: payload.intent,
              userMessageId: payload.user_message_id,
            };
          }
        }
      } else if (event === "status") {
        sendSse(res, "status", { intent: toIntent(data) });
      } else {
        sendSse(res, event, data);
      }
    }
  } catch (err) {
    console.error("Chat stream failed:", err.message);
    sendSse(res, "error", { message: "The response was interrupted." });
  }
  res.end();

  // Trigger Long-Term Memory extraction asynchronously AFTER stream closes
  if (extractionJob) {
    setImmediate(() => {
      runBackgroundExtraction(extractionJob).catch((err) => {
        console.warn("Background LTM extraction skipped:", err.message);
      });
    });
  }
}

// POST /api/chat/plan/resume
export async function resumePlan(req, res) {
  req.body = { ...(req.body || {}), resume_plan: true };
  return streamChat(req, res);
}
