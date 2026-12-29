import mongoose from "mongoose";

const playbookInputSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    label: { type: String, required: true, trim: true, maxlength: 80 },
    type: { type: String, enum: ["text", "number", "date", "select"], default: "text" },
    defaultValue: { type: String, default: "" },
    placeholder: { type: String, default: "" },
    required: { type: Boolean, default: true },
    options: { type: [String], default: [] },
  },
  { _id: false }
);

const playbookRunSchema = new mongoose.Schema(
  {
    runId: { type: String, required: true },
    threadId: { type: String, required: true },
    variables: { type: mongoose.Schema.Types.Mixed, default: {} },
    renderedPrompt: { type: String, default: "" },
    status: {
      type: String,
      enum: ["running", "completed", "paused", "failed"],
      default: "running",
    },
    summary: { type: String, default: "" },
    startedAt: { type: Date, default: Date.now },
    finishedAt: { type: Date, default: null },
  },
  { _id: false }
);

const playbookSchema = new mongoose.Schema(
  {
    playbookId: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: "", maxlength: 400 },
    promptTemplate: { type: String, required: true, maxlength: 8000 },
    inputSchema: { type: [playbookInputSchema], default: [] },
    requiredMcps: { type: [String], default: [] },
    defaultDbProfileId: { type: String, default: "local" },
    pinned: { type: Boolean, default: false },
    sourceThreadId: { type: String, default: null },
    sourceMessageId: { type: String, default: null },
    runHistory: { type: [playbookRunSchema], default: [] },
  },
  { timestamps: true }
);

playbookSchema.index({ userId: 1, pinned: -1, updatedAt: -1 });

export default mongoose.model("Playbook", playbookSchema);
