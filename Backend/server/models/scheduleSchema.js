import mongoose from "mongoose";

const scheduleSchema = new mongoose.Schema(
  {
    scheduleId: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: "", maxlength: 400 },
    kind: { type: String, enum: ["playbook", "prompt"], default: "prompt" },
    playbookId: { type: String, default: null },
    variables: { type: mongoose.Schema.Types.Mixed, default: {} },
    promptTemplate: { type: String, default: "", maxlength: 8000 },
    dbProfileId: { type: String, default: "local" },
    preset: {
      type: String,
      enum: ["hourly", "daily", "weekly", "monthly", "custom"],
      default: "daily",
    },
    cronExpression: { type: String, required: true, trim: true, maxlength: 64 },
    enabled: { type: Boolean, default: true },
    // Atomic run-lock fields to prevent duplicate concurrent runs across ticks/instances
    lockedAt: { type: Date, default: null },
    lockOwner: { type: String, default: null },
    lastRunAt: { type: Date, default: null },
    nextRunAt: { type: Date, default: null },
    lastStatus: {
      type: String,
      enum: ["never", "running", "success", "paused_hitl", "failed"],
      default: "never",
    },
    lastError: { type: String, default: "" },
    lastThreadId: { type: String, default: null },
    lastSummary: { type: String, default: "" },
    lastPendingApprovalsCount: { type: Number, default: 0 },
    failureCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

scheduleSchema.index({ enabled: 1, nextRunAt: 1 });
scheduleSchema.index({ userId: 1, updatedAt: -1 });

export default mongoose.model("Schedule", scheduleSchema);
