import mongoose from "mongoose";

const fileSchema = new mongoose.Schema(
  {
    fileId: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    filename: { type: String, required: true, trim: true },
    displayName: { type: String, default: "" },
    fileType: { type: String, required: true, lowercase: true },
    mimeType: { type: String, required: true },
    fileSize: { type: Number, required: true },
    source: { type: String, enum: ["uploaded", "generated"], required: true },
    threadId: String, // generated files only: the chat that created it
    sha256: String, // uploads only: detects the same PDF uploaded twice
    ragChunks: { type: Number, default: 0 },
    storagePath: { type: String, required: true },
    cloudUrl: { type: String, required: true },
  },
  { timestamps: true }
);

fileSchema.index({ userId: 1, createdAt: -1 });
fileSchema.index(
  { userId: 1, sha256: 1 },
  { unique: true, partialFilterExpression: { sha256: { $exists: true } } }
);

export default mongoose.model("GeneratedFile", fileSchema);
