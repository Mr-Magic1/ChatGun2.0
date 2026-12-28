import mongoose from "mongoose";

const usageTraceSchema = new mongoose.Schema(
  {
    traceId: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    threadId: { type: String, required: true },
    month: { type: String, required: true }, // YYYY-MM
    route: { type: String, default: "chat" },
    model: { type: String, default: "" },
    totalDurationMs: { type: Number, default: 0 },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    estimatedCostUsd: { type: Number, default: 0 },
    failingNode: { type: String, default: null },
    error: { type: String, default: null },
    ragScores: { type: [mongoose.Schema.Types.Mixed], default: [] },
    spans: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { timestamps: true }
);

usageTraceSchema.index({ userId: 1, month: 1, createdAt: -1 });

export default mongoose.model("UsageTrace", usageTraceSchema);
