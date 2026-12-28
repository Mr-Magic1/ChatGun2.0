import mongoose from "mongoose";

const fileSchema = new mongoose.Schema(
  {
    fileId: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    filename: { type: String, required: true, trim: true },
    displayName: { type: String, default: "" },
    fileType: { type: String, required: true, lowercase: true }, // File type generally describes the format or category of a file.
    mimeType: { type: String, required: true },   // MIME type is a standardized string that identifies the data format. e.g resume.pdf application/pdf
    fileSize: { type: Number, required: true },
    source: { type: String, enum: ["uploaded", "generated"], required: true },
    threadId: String, // generated files only: the chat that created it
    sha256: String, // uploads only: detects the same file uploaded twice
    ragChunks: { type: Number, default: 0 },
    ragTables: { type: [String], default: [] },
    indexStatus: { type: String, enum: ["indexed", "failed", "none"], default: "none" },
    indexError: { type: String, default: "" },
    storagePath: { type: String, required: true },
    cloudUrl: { type: String, default: "" },
  },
  { timestamps: true }
);

// Purpose: Quickly fetch files belonging to a particular user, sorted from newest to oldest
fileSchema.index({ userId: 1, createdAt: -1 });
fileSchema.index(
  { userId: 1, sha256: 1 },
  { unique: true, partialFilterExpression: { sha256: { $exists: true } } }
);

export default mongoose.model("GeneratedFile", fileSchema);
