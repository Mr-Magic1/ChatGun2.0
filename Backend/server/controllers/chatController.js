import ai from "../services/aiService.js";
import { finishTurn, toIntent } from "../services/chatService.js";
import { resolveProfileForInternal } from "../services/dbProfileService.js";
import { listAttached } from "../services/fileService.js";
import Thread from "../models/threadSchema.js";
import { ensureThread } from "../services/threadService.js";
import { HttpError } from "../utils/httpError.js";
import { openSse, readSse, sendSse } from "../utils/sse.js";

// POST /api/chat/stream
export async function streamChat(req, res) {
  const { userId } = req;
  const message = String(req.body?.message || "").trim();
  if (!message || message.length > 10000) {
    throw new HttpError(400, "message must be between 1 and 10000 characters");
  }
  const thread = await ensureThread(userId, req.body?.thread_id);
  const requestedProfile = String(req.body?.db_profile_id || "").trim().toLowerCase();
  const profileId = requestedProfile || thread.dbProfileId || "local";
  if (requestedProfile && requestedProfile !== thread.dbProfileId) {
    await Thread.updateOne(
      { userId, threadId: thread.threadId },
      { $set: { dbProfileId: profileId } }
    );
  }
  const dbProfile = await resolveProfileForInternal(userId, profileId);
  const files = await listAttached(userId, thread.threadId);

  const upstream = await ai.post("/chat/stream",
    {
      message,
      thread_id: thread.threadId,
      user_id: userId,
      files: files.map((f) => ({ id: f.fileId, name: f.filename })),
      db_profile_id: profileId,
      db_profile: dbProfile,
      dry_run: Boolean(req.body?.dry_run),
    },
    { responseType: "stream" }
  );
  openSse(res);
  res.on("close", () => {
    if (!res.writableEnded) upstream.data.destroy(); // user left: stop generating
  });

  try {
    for await (const { event, data } of readSse(upstream.data)) {
      if (event === "done") {
        sendSse(res, "done", await finishTurn({ userId, thread, message, done: data }));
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
}
