import mongoose from "mongoose";

const refreshSessionSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    name: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, unique: true, sparse: true },
    passwordHash: { type: String, default: "" },
    avatar: { type: String, default: "" },
    role: { type: String, enum: ["user", "admin"], default: "user" },
    ltmAutoExtract: { type: Boolean, default: true },
    refreshSessions: { type: [refreshSessionSchema], default: [] },
    // Legacy optional field kept for backward compatibility with older dev records
    firebaseUid: { type: String },
  },
  { timestamps: true }
);

userSchema.index(
  { firebaseUid: 1 },
  { unique: true, partialFilterExpression: { firebaseUid: { $type: "string" } } }
);

export default mongoose.model("User", userSchema);
