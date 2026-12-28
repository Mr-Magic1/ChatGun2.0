import DbProfile from "../models/dbProfileSchema.js";
import User from "../models/userSchema.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";
import { verifyPassword } from "./authService.js";
import * as vault from "./vault.js";

const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const MONGO_URI_RE = /^mongodb(\+srv)?:\/\//i;
const ENVS = new Set(["local", "staging", "prod"]);
const POLICIES = new Set(["hitl_writes", "read_only_locked", "strict_critical"]);

export function getBuiltinLocalProfile() {
  const rawUri = process.env.MONGO_URI || "mongodb://localhost:27017/ChatGun";
  const masked = vault.maskSecretValue(rawUri, "mongodb");
  const defaultDb = rawUri.split("/").slice(3).join("/").split("?")[0] || "ChatGun";
  return {
    profile_id: "local",
    label: "Local MongoDB",
    env: "local",
    mode: "local",
    uri_ref: "",
    masked_uri: masked,
    default_db: defaultDb,
    policy: "hitl_writes",
    require_typed_id_on_writes: false,
    allow_system_db_writes: false,
    max_query_limit: 200,
    is_builtin: true,
  };
}

function computeEffectivePolicy(doc) {
  const unlocked =
    doc.policy === "read_only_locked" &&
    doc.writeUnlockUntil &&
    new Date(doc.writeUnlockUntil).getTime() > Date.now();
  return {
    effectivePolicy: unlocked ? "strict_critical" : doc.policy,
    writeUnlocked: Boolean(unlocked),
  };
}

function formatProfile(doc) {
  const { effectivePolicy, writeUnlocked } = computeEffectivePolicy(doc);
  return {
    profile_id: doc.profileId,
    label: doc.label,
    env: doc.env,
    mode: doc.mode,
    uri_ref: `vault://${doc.uriRef}`,
    masked_uri: doc.maskedUri,
    default_db: doc.defaultDb,
    policy: doc.policy,
    effective_policy: effectivePolicy,
    write_unlocked: writeUnlocked,
    write_unlock_until: writeUnlocked ? doc.writeUnlockUntil : null,
    require_typed_id_on_writes: Boolean(doc.requireTypedIdOnWrites),
    allow_system_db_writes: Boolean(doc.allowSystemDbWrites),
    max_query_limit: doc.maxQueryLimit || 100,
    is_builtin: false,
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
  };
}

function inferMode(uri) {
  return /^mongodb\+srv:\/\//i.test(uri) || /mongodb\.net/i.test(uri) ? "atlas" : "local";
}

function inferDefaultDb(uri) {
  try {
    const parsed = new URL(uri.replace(/^mongodb\+srv:\/\//i, "https://").replace(/^mongodb:\/\//i, "http://"));
    const name = (parsed.pathname || "").replace(/^\/+/, "").split("/")[0];
    return name || "ChatGun";
  } catch {
    return "ChatGun";
  }
}

export async function listProfiles(userId) {
  const custom = await DbProfile.find({ userId }).sort({ env: 1, label: 1 });
  return [getBuiltinLocalProfile(), ...custom.map(formatProfile)];
}

export async function createProfile(userId, input) {
  const profileId = String(input?.profile_id || "").trim().toLowerCase();
  if (!PROFILE_ID_RE.test(profileId)) {
    throw new HttpError(400, "profile_id must be 1-48 chars (lowercase letters, digits, '-' or '_').");
  }
  if (profileId === "local") {
    throw new HttpError(409, "The built-in 'local' profile already exists.");
  }

  const uri = String(input?.uri || "").trim();
  if (!MONGO_URI_RE.test(uri)) {
    throw new HttpError(400, "MongoDB URI must start with 'mongodb://' or 'mongodb+srv://'.");
  }

  const existing = await DbProfile.findOne({ userId, profileId });
  if (existing) {
    throw new HttpError(409, `Profile '${profileId}' already exists.`);
  }

  const env = ENVS.has(input?.env) ? input.env : inferMode(uri) === "atlas" ? "staging" : "local";
  const defaultPolicy = env === "prod" ? "read_only_locked" : "hitl_writes";
  const policy = POLICIES.has(input?.policy) ? input.policy : defaultPolicy;
  const label = String(input?.label || profileId).trim().slice(0, 80);
  const defaultDb = String(input?.default_db || "").trim() || inferDefaultDb(uri);
  const mode = inferMode(uri);
  const uriRef = `mongo/${profileId}`;
  const maskedUri = vault.maskSecretValue(uri, "mongodb");
  const maxQueryLimit = Math.min(500, Math.max(1, Number.parseInt(input?.max_query_limit, 10) || 100));

  await vault.setSecret(userId, {
    keyName: uriRef,
    value: uri,
    label: `${label} MongoDB URI`,
    category: "mongodb",
  });

  try {
    const doc = await DbProfile.create({
      userId,
      profileId,
      label,
      env,
      mode,
      uriRef,
      maskedUri,
      defaultDb,
      policy,
      requireTypedIdOnWrites:
        input?.require_typed_id_on_writes != null
          ? Boolean(input.require_typed_id_on_writes)
          : env === "prod",
      allowSystemDbWrites: Boolean(input?.allow_system_db_writes),
      maxQueryLimit,
    });
    return formatProfile(doc);
  } catch (err) {
    try {
      await vault.deleteSecret(userId, uriRef);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export async function updateProfile(userId, profileId, input) {
  const pid = String(profileId || "").trim().toLowerCase();
  if (pid === "local") {
    throw new HttpError(400, "The built-in 'local' profile is managed via server environment variables.");
  }

  const doc = await DbProfile.findOne({ userId, profileId: pid });
  if (!doc) throw new HttpError(404, `Profile '${pid}' not found.`);

  if (input?.label != null) doc.label = String(input.label).trim().slice(0, 80) || doc.label;
  if (input?.env && ENVS.has(input.env)) doc.env = input.env;
  if (input?.policy && POLICIES.has(input.policy)) doc.policy = input.policy;
  if (input?.default_db != null && String(input.default_db).trim()) {
    doc.defaultDb = String(input.default_db).trim();
  }
  if (input?.require_typed_id_on_writes != null) {
    doc.requireTypedIdOnWrites = Boolean(input.require_typed_id_on_writes);
  }
  if (input?.allow_system_db_writes != null) {
    doc.allowSystemDbWrites = Boolean(input.allow_system_db_writes);
  }
  if (input?.max_query_limit != null) {
    doc.maxQueryLimit = Math.min(500, Math.max(1, Number.parseInt(input.max_query_limit, 10) || 100));
  }

  if (input?.uri && String(input.uri).trim()) {
    const newUri = String(input.uri).trim();
    if (!MONGO_URI_RE.test(newUri)) {
      throw new HttpError(400, "MongoDB URI must start with 'mongodb://' or 'mongodb+srv://'.");
    }
    await vault.setSecret(userId, {
      keyName: doc.uriRef,
      value: newUri,
      label: `${doc.label} MongoDB URI`,
      category: "mongodb",
    });
    doc.maskedUri = vault.maskSecretValue(newUri, "mongodb");
    doc.mode = inferMode(newUri);
  }

  await doc.save();
  return formatProfile(doc);
}

export async function deleteProfile(userId, profileId) {
  const pid = String(profileId || "").trim().toLowerCase();
  if (pid === "local") {
    throw new HttpError(400, "Cannot delete the built-in 'local' profile.");
  }

  const doc = await DbProfile.findOneAndDelete({ userId, profileId: pid });
  if (!doc) throw new HttpError(404, `Profile '${pid}' not found.`);

  try {
    await vault.deleteSecret(userId, doc.uriRef);
  } catch {
    // ignore if vault entry was already deleted
  }
  try {
    await ai.delete(`/db/profiles/${encodeURIComponent(pid)}`);
  } catch {
    // ignore if AI service isn't running or profile wasn't cached in MCP
  }

  return { deleted: true, profile_id: pid };
}

/** Server-internal helper returning decrypted URI strictly for trusted AI-service RPCs. */
export async function resolveProfileForInternal(userId, profileId = "local") {
  const pid = String(profileId || "local").trim().toLowerCase() || "local";
  if (pid === "local") {
    const local = getBuiltinLocalProfile();
    return {
      profile_id: "local",
      label: local.label,
      env: local.env,
      default_db: local.default_db,
      policy: local.policy,
      allow_system_db_writes: local.allow_system_db_writes,
      max_query_limit: local.max_query_limit,
      uri: null,
    };
  }

  const doc = await DbProfile.findOne({ userId, profileId: pid });
  if (!doc) throw new HttpError(404, `Profile '${pid}' not found.`);
  const uri = await vault.getDecryptedSecret(userId, doc.uriRef);
  if (!uri) throw new HttpError(404, `Encrypted URI for profile '${pid}' is missing from Vault.`);

  const { effectivePolicy } = computeEffectivePolicy(doc);
  return {
    profile_id: doc.profileId,
    label: doc.label,
    env: doc.env,
    default_db: doc.defaultDb,
    policy: effectivePolicy,
    allow_system_db_writes: doc.allowSystemDbWrites,
    max_query_limit: doc.maxQueryLimit,
    uri,
  };
}

export async function unlockProfileWrites(
  userId,
  profileId,
  { confirm, password, confirmText, minutes = 15 } = {}
) {
  const pid = String(profileId || "").trim().toLowerCase();
  if (!confirm) {
    throw new HttpError(400, "Explicit confirm=true is required to unlock production writes.");
  }
  const doc = await DbProfile.findOne({ userId, profileId: pid });
  if (!doc) throw new HttpError(404, `Profile '${pid}' not found.`);

  const user = userId === "demo-user" ? null : await User.findOne({ userId });
  if (user && user.passwordHash) {
    const valid = await verifyPassword(String(password || ""), user.passwordHash);
    if (!valid) {
      throw new HttpError(401, "Password re-authentication failed.");
    }
  } else if (String(confirmText || "").trim() !== pid) {
    throw new HttpError(
      400,
      `Type '${pid}' in confirm_text to unlock temporary write access on this profile.`
    );
  }

  const safeMinutes = Math.min(60, Math.max(1, Number.parseInt(minutes, 10) || 15));
  doc.writeUnlockUntil = new Date(Date.now() + safeMinutes * 60 * 1000);
  await doc.save();
  return formatProfile(doc);
}

export async function lockProfileWrites(userId, profileId) {
  const pid = String(profileId || "").trim().toLowerCase();
  const doc = await DbProfile.findOne({ userId, profileId: pid });
  if (!doc) throw new HttpError(404, `Profile '${pid}' not found.`);
  doc.writeUnlockUntil = null;
  await doc.save();
  return formatProfile(doc);
}

export async function testProfileConnection(userId, profileId = "local") {
  const payload = await resolveProfileForInternal(userId, profileId);
  const { data } = await ai.post("/db/profiles/test", payload);
  return data;
}
