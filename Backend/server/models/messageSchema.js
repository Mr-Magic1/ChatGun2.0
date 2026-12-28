import mongoose from "mongoose";

const ragSourceSchema = new mongoose.Schema(
  {
    fileId: String,
    filename: String,
    fileType: String,
    page: Number,
    charStart: Number,
    charEnd: Number,
    lineStart: Number,
    lineEnd: Number,
    excerpt: String,
    vectorScore: Number,
    bm25Score: Number,
    rrfScore: Number,
    rerankScore: Number,
    matchedBy: { type: [String], default: [] },
  },
  { _id: false }
);

const memoryUsedSchema = new mongoose.Schema(
  {
    memoryId: String,
    type: String,
    content: String,
    scope: String,
    sensitivity: String,
    pinned: Boolean,
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    messageId: {
      type: String,
      required: true,
      unique: true,
    },
    userId: {
      type: String,
      required: true,
    },
    threadId: {
      type: String,
      required: true,
      index: true,
    },
    parentMessageId: {
      type: String,
      default: null,
    },
    branchId: {
      type: String,
      default: "main",
    },
    role: {
      type: String,
      enum: ["user", "assistant"],
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
    intent: {
      type: String,
      default: null,
    },
    fileId: {
      type: String,
      default: null,
    },
    fileType: {
      type: String,
      default: null,
    },
    fileName: {
      type: String,
      default: null,
    },
    displayName: {
      type: String,
      default: null,
    },
    cloudUrl: {
      type: String,
      default: null,
    },
    previewUrl: {
      type: String,
      default: null,
    },
    downloadUrl: {
      type: String,
      default: null,
    },
    ragSources: {
      type: [ragSourceSchema],
      default: [],
    },
    pendingApprovals: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    planSteps: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    planPaused: {
      type: Boolean,
      default: false,
    },
    dataBlocks: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    memoriesUsed: {
      type: [memoryUsedSchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

messageSchema.index({ threadId: 1, createdAt: 1 });

const Message = mongoose.model("Message", messageSchema);

export default Message;
