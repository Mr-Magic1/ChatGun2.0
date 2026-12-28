import * as auth from "../services/authService.js";

const COOKIE_SECURE = process.env.COOKIE_SECURE === "true";

function setAuthCookies(res, { accessToken, refreshToken, accessTtlSeconds, refreshTtlMs }) {
  res.cookie("access_token", accessToken, {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: "lax",
    path: "/api",
    maxAge: accessTtlSeconds * 1000,
  });
  res.cookie("refresh_token", refreshToken, {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: "lax",
    path: "/api/auth",
    maxAge: refreshTtlMs,
  });
}

function clearAuthCookies(res) {
  res.clearCookie("access_token", { path: "/api" });
  res.clearCookie("refresh_token", { path: "/api/auth" });
}

export function getConfig(_req, res) {
  res.json({
    success: true,
    auth_mode: auth.getAuthMode(),
  });
}

export async function register(req, res) {
  const session = await auth.registerUser({
    name: req.body?.name,
    email: req.body?.email,
    password: req.body?.password,
  });
  setAuthCookies(res, session);
  res.status(201).json({
    success: true,
    user: session.user,
    access_token: session.accessToken,
  });
}

export async function login(req, res) {
  const session = await auth.loginUser({
    email: req.body?.email,
    password: req.body?.password,
  });
  setAuthCookies(res, session);
  res.json({
    success: true,
    user: session.user,
    access_token: session.accessToken,
  });
}

export async function refresh(req, res) {
  const session = await auth.refreshSession(req.cookies?.refresh_token);
  setAuthCookies(res, session);
  res.json({
    success: true,
    user: session.user,
    access_token: session.accessToken,
  });
}

export async function logout(req, res) {
  await auth.logoutSession(req.cookies?.refresh_token);
  clearAuthCookies(res);
  res.json({ success: true });
}

export async function me(req, res) {
  const user = await auth.getUserById(req.userId);
  res.json({
    success: true,
    auth_mode: auth.getAuthMode(),
    auth_via: req.authVia,
    user,
  });
}
