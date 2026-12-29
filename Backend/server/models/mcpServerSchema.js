import mongoose from "mongoose";

const secretRefSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    vaultKey: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const mcpServerSchema = new mongoose.Schema(
  {
    serverId: { type: String, required: true, trim: true, lowercase: true },
    userId: { type: String, required: true },
    label: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: "", maxlength: 300 },
    transport: { type: String, enum: ["stdio", "streamable_http"], default: "stdio" },
    enabled: { type: Boolean, default: true },
    command: { type: String, default: "" },
    args: { type: [String], default: [] },
    url: { type: String, default: "" },
    envRefs: { type: [secretRefSchema], default: [] },
    headerRefs: { type: [secretRefSchema], default: [] },
  },
  { timestamps: true }
);

mcpServerSchema.index({ userId: 1, serverId: 1 }, { unique: true });

export default mongoose.model("McpServer", mcpServerSchema);
