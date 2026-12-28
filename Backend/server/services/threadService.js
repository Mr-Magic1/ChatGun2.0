import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";

// Creates the chat on first use. Another user's chat behaves as "not found".
export async function ensureThread(userId, threadId, opts = {}) {
  if (typeof threadId !== "string" || !threadId || threadId.length > 200) {
    throw new HttpError(400, "A valid thread_id is required");
  }
  const onInsert = { userId };
  if (typeof opts.incognito === "boolean") onInsert.incognito = opts.incognito;
  const thread = await Thread.findOneAndUpdate(
    { threadId },
    { $setOnInsert: onInsert },
    { upsert: true, returnDocument: "after" }
  );
  if (thread.userId !== userId) throw new HttpError(404, "Chat not found");
  return thread;
}

export async function findThread(userId, threadId) {
  const thread = await Thread.findOne({ userId, threadId });
  if (!thread) throw new HttpError(404, "Chat not found");
  return thread;
}

// Library files stay; only the chat, its messages and its memory are removed
export async function removeThread(userId, threadId) {
  await findThread(userId, threadId);
  await ai.delete(`/memory/${encodeURIComponent(threadId)}`);
  await Message.deleteMany({ userId, threadId });   // is thread ki saari message delete kar dega
  await Thread.deleteOne({ userId, threadId });  // Aur phir yeh thread ko hi delete kar dega
}
