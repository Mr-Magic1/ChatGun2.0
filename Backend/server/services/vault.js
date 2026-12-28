import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import VaultSecret from "../models/secretSchema.js";
import { HttpError } from "../utils/httpError.js";

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const VAULT_KEY_FILE = path.join(DATA_DIR, ".vault.key");
const ALLOWED_CATEGORIES = new Set(["mongodb", "atlas_api", "github", "ai", "oauth", "other"]);

let cachedMasterKey = null;

export function hasConfiguredVaultKey() {
  return Boolean((process.env.VAULT_MASTER_KEY || "").trim());
}

function getMasterKey() {
  const envKey = (process.env.VAULT_MASTER_KEY || "").trim();
  if (envKey) {
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
      return Buffer.from(envKey, "hex");
    }
    try {
      const b64 = Buffer.from(envKey, "base64");
      if (b64.length === 32) return b64;
    } catch {
      // fall through to SHA-256 key derivation
    }
    return crypto.createHash("sha256").update(envKey).digest();
  }

  if (cachedMasterKey) return cachedMasterKey;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(VAULT_KEY_FILE)) {
    const hex = fs.readFileSync(VAULT_KEY_FILE, "utf8").trim();
    if (/^[0-9a-fA-F]{64}$/.test(hex)) {
      cachedMasterKey = Buffer.from(hex, "hex");
      return cachedMasterKey;
    }
  }

  const key = crypto.randomBytes(32);
  fs.writeFileSync(VAULT_KEY_FILE, key.toString("hex"), { mode: 0o600 });
  cachedMasterKey = key;
  return cachedMasterKey;
}

export function maskSecretValue(value, category = "other") {
  const raw = String(value || "").trim();
  if (!raw) return "••••";
  if (category === "mongodb" || /^mongodb(\+srv)?:\/\//i.test(raw)) {
    return raw.replace(/(\/\/)([^/@\s]+@)/, "$1****@").slice(0, 80);
  }
  if (raw.length <= 8) return "••••";
  return `••••${raw.slice(-4)}`;
}

export function encryptSecret(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getMasterKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
  };
}

export function decryptSecret({ ciphertext, iv, authTag }) {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getMasterKey(),
    Buffer.from(iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(authTag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

function formatSecretMeta(doc) {
  return {
    key_name: doc.keyName,
    label: doc.label || doc.keyName,
    category: doc.category,
    masked_preview: doc.maskedPreview,
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
  };
}

function normalizeKeyName(keyName) {
  const clean = String(keyName || "").trim();
  if (!clean || !/^[a-zA-Z0-9._/-]{2,80}$/.test(clean)) {
    throw new HttpError(
      400,
      "Secret key_name must be 2-80 chars using letters, numbers, '.', '_', '-', or '/'."
    );
  }
  return clean;
}

export async function setSecret(userId, { keyName, value, label = "", category = "other" }) {
  const cleanKey = normalizeKeyName(keyName);
  const rawValue = String(value ?? "").trim();
  if (!rawValue) {
    throw new HttpError(400, "Secret value cannot be empty.");
  }
  const cleanCategory = ALLOWED_CATEGORIES.has(category) ? category : "other";
  const encrypted = encryptSecret(rawValue);
  const maskedPreview = maskSecretValue(rawValue, cleanCategory);

  const doc = await VaultSecret.findOneAndUpdate(
    { userId, keyName: cleanKey },
    {
      $set: {
        label: String(label || cleanKey).trim().slice(0, 80),
        category: cleanCategory,
        maskedPreview,
        ...encrypted,
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  );
  return formatSecretMeta(doc);
}

export async function listSecretMetadata(userId) {
  const docs = await VaultSecret.find({ userId })
    .select("keyName label category maskedPreview createdAt updatedAt")
    .sort({ updatedAt: -1 });
  return docs.map(formatSecretMeta);
}

export async function deleteSecret(userId, keyName) {
  const cleanKey = normalizeKeyName(keyName);
  const result = await VaultSecret.deleteOne({ userId, keyName: cleanKey });
  if (result.deletedCount === 0) {
    throw new HttpError(404, `Secret '${cleanKey}' not found.`);
  }
  return { deleted: true, key_name: cleanKey };
}

/** Internal server-only helper. Never expose decrypted values via HTTP GET or LLM context. */
export async function getDecryptedSecret(userId, keyName) {
  const cleanKey = normalizeKeyName(keyName);
  const doc = await VaultSecret.findOne({ userId, keyName: cleanKey });
  if (!doc) return null;
  return decryptSecret(doc);
}
