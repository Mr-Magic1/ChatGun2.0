import { getAuthMode, verifyAccessToken } from "../services/authService.js";

function extractToken(req) {
  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  return req.cookies?.access_token || "";
}

export function currentUser(req, res, next) {
  const token = extractToken(req);

  if (token) {
    const payload = verifyAccessToken(token);
    if (!payload) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired access token.",
      });
    }
    req.userId = payload.sub;
    req.userRole = payload.role || "user";
    req.authVia = "jwt";
    return next();
  }

  if (getAuthMode() === "required") {
    return res.status(401).json({
      success: false,
      message: "Authentication required. Please sign in.",
    });
  }

  req.userId = "demo-user";
  req.userRole = "admin";
  req.authVia = "dev";
  return next();
}
