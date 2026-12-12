import mongoose from "mongoose";

const fileSchema = new mongoose.Schema(
  {
    fileId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    threadId: {
      type: String,
      default: null,
      index: true,
    },
    filename: {
      type: String,
      required: true,
      trim: true,
    },
    displayName: {
      type: String,
      default: "",
      trim: true,
    },
    fileType: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    mimeType: {
      type: String,
      required: true,
    },
    fileSize: {
      type: Number,
      required: true,
      min: 0,
    },
    storageProvider: {
      type: String,
      default: "cloudinary",
    },
    source: {
      type: String,
      enum: ["generated", "uploaded"],
      default: "generated",
      index: true,
    },
    ragIndexed: {
      type: Boolean,
      default: false,
    },
    ragChunks: {
      type: Number,
      default: 0,
      min: 0,
    },
    storagePath: {
      type: String,
      required: true,
    },
    cloudUrl: {
      type: String,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

fileSchema.index({ createdAt: -1 });
fileSchema.index({ threadId: 1, createdAt: -1 });

const GeneratedFile = mongoose.model("GeneratedFile", fileSchema);

export default GeneratedFile;
