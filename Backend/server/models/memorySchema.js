import mongoose from "mongoose";

const memorySchema = new mongoose.Schema(
  {
    memoryId: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    type: {
      type: String,
      enum: ["semantic", "glossary", "episodic", "procedural"],
      default: "semantic",
      index: true,
    },
    content: { type: String, required: true, trim: true, maxlength: 2000 },
    tags: { type: [String], default: [] },
    scope: { type: String, default: "global", trim: true, index: true }, // global | db_profile:<id> | thread:<id>
    sensitivity: {
      type: String,
      enum: ["standard", "local_only"],
      default: "standard",
      index: true,
    },
    confidence: { type: Number, default: 0.8, min: 0, max: 1 },
    pinned: { type: Boolean, default: false, index: true },
    usageCount: { type: Number, default: 0 },
    lastUsedAt: { type: Date, default: null },
    sourceThreadId: { type: String, default: null },
    sourceMessageId: { type: String, default: null },
    supersededBy: { type: String, default: null },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

memorySchema.index({ userId: 1, pinned: -1, updatedAt: -1 });
memorySchema.index({ userId: 1, type: 1, scope: 1 });
memorySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model("Memory", memorySchema);
