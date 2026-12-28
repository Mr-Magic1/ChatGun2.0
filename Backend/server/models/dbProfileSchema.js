import mongoose from "mongoose";

const dbProfileSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    profileId: { type: String, required: true, trim: true, lowercase: true },
    label: { type: String, required: true, trim: true },
    env: { type: String, enum: ["local", "staging", "prod"], default: "staging" },
    mode: { type: String, enum: ["local", "atlas"], default: "atlas" },
    uriRef: { type: String, required: true }, // e.g. "mongo/atlas-staging" inside Vault
    maskedUri: { type: String, required: true },
    defaultDb: { type: String, default: "ChatGun" },
    policy: {
      type: String,
      enum: ["hitl_writes", "read_only_locked", "strict_critical"],
      default: "hitl_writes",
    },
    requireTypedIdOnWrites: { type: Boolean, default: false },
    allowSystemDbWrites: { type: Boolean, default: false },
    maxQueryLimit: { type: Number, default: 100, min: 1, max: 500 },
    writeUnlockUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

dbProfileSchema.index({ userId: 1, profileId: 1 }, { unique: true });

export default mongoose.model("DbProfile", dbProfileSchema);
