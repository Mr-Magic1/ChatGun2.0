import mongoose from "mongoose";

const threadSchema = new mongoose.Schema(
  {
    threadId: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    title: { type: String, default: "New Chat", maxlength: 120 },
    fileIds: { type: [String], default: [] }, // Files attached to this chat
    dbProfileId: { type: String, default: "local" },
    incognito: { type: Boolean, default: false },
    localOnly: { type: Boolean, default: false },
    llmProvider: { type: String, default: "" },
    parentThreadId: { type: String, default: null },
    forkFromMessageId: { type: String, default: null },
    branchGroupId: { type: String, default: null },
    branchLabel: { type: String, default: "" },
    lastMessage: { type: String, default: "" },
    lastIntent: { type: String, default: null },
    messageCount: { type: Number, default: 0 },
    memory: { type: Object, default: null },
    isArchived: { type: Boolean, default: false },
  },
  { timestamps: true }
);

threadSchema.index({ userId: 1, updatedAt: -1 });
threadSchema.index({ userId: 1, branchGroupId: 1 });

export default mongoose.model("Thread", threadSchema);
