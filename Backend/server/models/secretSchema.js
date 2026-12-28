import mongoose from "mongoose";

const secretSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    keyName: { type: String, required: true, trim: true },
    label: { type: String, trim: true, default: "" },
    category: {
      type: String,
      enum: ["mongodb", "atlas_api", "github", "ai", "oauth", "other"],
      default: "other",
    },
    maskedPreview: { type: String, required: true },
    ciphertext: { type: String, required: true },
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
  },
  { timestamps: true }
);

secretSchema.index({ userId: 1, keyName: 1 }, { unique: true });

export default mongoose.model("VaultSecret", secretSchema);
