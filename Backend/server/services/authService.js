import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import User from "../models/userSchema.js";
import { HttpError } from "../utils/httpError.js";

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const JWT_SECRET_FILE = path.join(DATA_DIR, ".jwt.secret");

const ACCESS_TTL_SECONDS = 15 * 60; // 15 minutes
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_REFRESH_SESSIONS = 10;

let cachedJwtSecret = null;

export function getAuthMode() {
  const raw = (process.env.AUTH_MODE || "dev").trim().toLowerCase();
  return raw === "required" || raw === "strict" ? "required" : "dev";
}

function getJwtSecret() {
  const envSecret = (process.env.AUTH_JWT_SECRET || "").trim();
  if (envSecret) return envSecret;

  if (cachedJwtSecret) return cachedJwtSecret;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(JWT_SECRET_FILE)) {
    const existing = fs.readFileSync(JWT_SECRET_FILE, "utf8").trim();
    if (existing.length >= 32) {
      cachedJwtSecret = existing;
      return cachedJwtSecret;
    }
  }

  const generated = crypto.randomBytes(48).toString("hex");
  fs.writeFileSync(JWT_SECRET_FILE, generated, { mode: 0o600 });
  cachedJwtSecret = generated;
  return cachedJwtSecret;
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input) {
  return Buffer.from(input, "base64url").toString("utf8");
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith("scrypt:")) return false;
  const [, salt, hexKey] = storedHash.split(":");
  if (!salt || !hexKey) return false;
  const expected = Buffer.from(hexKey, "hex");
  const derived = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, expected.length, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function signAccessToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.userId,
      email: user.email,
      role: user.role || "user",
      iat: now,
      exp: now + ACCESS_TTL_SECONDS,
    })
  );
  const data = `${header}.${payload}`;
  const signature = crypto
    .createHmac("sha256", getJwtSecret())
    .update(data)
    .digest("base64url");
  return `${data}.${signature}`;
}

export function verifyAccessToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const data = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(data)
    .digest();
  let actualSig;
  try {
    actualSig = Buffer.from(sigB64, "base64url");
  } catch {
    return null;
  }
  if (expectedSig.length !== actualSig.length) return null;
  if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

  try {
    const header = JSON.parse(base64UrlDecode(headerB64));
    if (header.alg !== "HS256") return null;
    const payload = JSON.parse(base64UrlDecode(payloadB64));
    const now = Math.floor(Date.now() / 1000);
    if (!payload.sub || !payload.exp || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function formatPublicUser(user) {
  return {
    user_id: user.userId,
    name: user.name || "",
    email: user.email || "",
    avatar: user.avatar || "",
    role: user.role || "user",
    created_at: user.createdAt,
  };
}

function makeRefreshSession() {
  const rawToken = crypto.randomBytes(48).toString("hex");
  return {
    rawToken,
    entry: {
      tokenHash: sha256Hex(rawToken),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      createdAt: new Date(),
    },
  };
}

function pruneSessions(sessions) {
  const now = Date.now();
  return (sessions || [])
    .filter((s) => new Date(s.expiresAt).getTime() > now)
    .slice(-MAX_REFRESH_SESSIONS);
}

export async function registerUser({ name, email, password }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanName = String(name || "").trim().slice(0, 80);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new HttpError(400, "Please enter a valid email address.");
  }
  if (typeof password !== "string" || password.length < 8) {
    throw new HttpError(400, "Password must be at least 8 characters.");
  }

  const existing = await User.findOne({ email: cleanEmail });
  if (existing) {
    throw new HttpError(409, "An account with this email already exists.");
  }

  const passwordHash = await hashPassword(password);
  const { rawToken, entry } = makeRefreshSession();
  const user = await User.create({
    userId: crypto.randomUUID().replace(/-/g, ""),
    name: cleanName || cleanEmail.split("@")[0],
    email: cleanEmail,
    passwordHash,
    role: "user",
    refreshSessions: [entry],
  });

  return {
    user: formatPublicUser(user),
    accessToken: signAccessToken(user),
    refreshToken: rawToken,
    accessTtlSeconds: ACCESS_TTL_SECONDS,
    refreshTtlMs: REFRESH_TTL_MS,
  };
}

export async function loginUser({ email, password }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail || typeof password !== "string" || !password) {
    throw new HttpError(400, "Email and password are required.");
  }

  const user = await User.findOne({ email: cleanEmail });
  const valid = user ? await verifyPassword(password, user.passwordHash) : false;
  if (!user || !valid) {
    throw new HttpError(401, "Invalid email or password.");
  }

  const { rawToken, entry } = makeRefreshSession();
  const sessions = [...pruneSessions(user.refreshSessions), entry].slice(-MAX_REFRESH_SESSIONS);
  user.refreshSessions = sessions;
  await user.save();

  return {
    user: formatPublicUser(user),
    accessToken: signAccessToken(user),
    refreshToken: rawToken,
    accessTtlSeconds: ACCESS_TTL_SECONDS,
    refreshTtlMs: REFRESH_TTL_MS,
  };
}

export async function refreshSession(rawRefreshToken) {
  if (!rawRefreshToken) {
    throw new HttpError(401, "Missing refresh token.");
  }
  const tokenHash = sha256Hex(rawRefreshToken);
  const user = await User.findOne({
    "refreshSessions.tokenHash": tokenHash,
  });
  if (!user) {
    throw new HttpError(401, "Invalid or revoked refresh token.");
  }

  const matched = user.refreshSessions.find((s) => s.tokenHash === tokenHash);
  if (!matched || new Date(matched.expiresAt).getTime() <= Date.now()) {
    user.refreshSessions = pruneSessions(user.refreshSessions);
    await user.save();
    throw new HttpError(401, "Refresh token expired.");
  }

  // Rotate refresh token on every refresh
  const { rawToken, entry } = makeRefreshSession();
  const remaining = pruneSessions(
    user.refreshSessions.filter((s) => s.tokenHash !== tokenHash)
  );
  user.refreshSessions = [...remaining, entry].slice(-MAX_REFRESH_SESSIONS);
  await user.save();

  return {
    user: formatPublicUser(user),
    accessToken: signAccessToken(user),
    refreshToken: rawToken,
    accessTtlSeconds: ACCESS_TTL_SECONDS,
    refreshTtlMs: REFRESH_TTL_MS,
  };
}

export async function logoutSession(rawRefreshToken) {
  if (!rawRefreshToken) return;
  const tokenHash = sha256Hex(rawRefreshToken);
  await User.updateOne(
    { "refreshSessions.tokenHash": tokenHash },
    { $pull: { refreshSessions: { tokenHash } } }
  );
}

export async function getUserById(userId) {
  if (userId === "demo-user" && getAuthMode() === "dev") {
    return {
      user_id: "demo-user",
      name: "Local Dev User",
      email: "dev@local.chatgun",
      avatar: "",
      role: "admin",
      is_dev_user: true,
    };
  }
  const user = await User.findOne({ userId });
  return user ? formatPublicUser(user) : null;
}
