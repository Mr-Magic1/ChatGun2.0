import mongoose from "mongoose";

const threadSchema = new mongoose.Schema(
  {
    threadId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      default: "New Chat",
    },
    lastMessage: {
      type: String,
      default: "",
      maxlength: 500,
    },
    lastIntent: {
      type: String,
      default: null,
    },
    messageCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    isArchived: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

threadSchema.index({ isArchived: 1, updatedAt: -1 });

const Thread = mongoose.model("Thread", threadSchema);

export default Thread;
