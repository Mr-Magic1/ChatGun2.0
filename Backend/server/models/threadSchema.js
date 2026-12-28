import mongoose from "mongoose";

const threadSchema = new mongoose.Schema(
  {
    threadId: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    title: { type: String, default: "New Chat", maxlength: 120 },
    fileIds: { type: [String], default: [] }, // PDFs attached to this chat
    dbProfileId: { type: String, default: "local" },
    incognito: { type: Boolean, default: false },
    lastMessage: { type: String, default: "" },
    lastIntent: { type: String, default: null },
    messageCount: { type: Number, default: 0 },
    memory: { type: Object, default: null },
    isArchived: { type: Boolean, default: false },
  },
  { timestamps: true }
);

threadSchema.index({ userId: 1, updatedAt: -1 });

export default mongoose.model("Thread", threadSchema);
