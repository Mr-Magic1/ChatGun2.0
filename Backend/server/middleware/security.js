/**
 * Zero-dependency security headers (CSP, frame/sniff/referrer guards) and
 * sliding-window rate limiter for Express Gateway routes.
 */

const _buckets = new Map();

export function securityHeaders(_req, res, next) {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "img-src 'self' data: blob: https://res.cloudinary.com",
      "media-src 'self' blob: https://res.cloudinary.com",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self' http://localhost:3000 http://127.0.0.1:3000 http://localhost:5173 http://127.0.0.1:5173",
    ].join("; "),
  });
  next();
}

export function createRateLimiter({ windowMs = 60_000, max = 180, keyPrefix = "api" } = {}) {
  return (req, res, next) => {
    if (process.env.NODE_ENV === "test") return next();
    const limit = Number.parseInt(process.env.RATE_LIMIT_MAX || "", 10) || max;
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const key = `${keyPrefix}:${ip}`;

    let entry = _buckets.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { windowStart: now, count: 0 };
      _buckets.set(key, entry);
    }
    entry.count += 1;

    // Periodic bound to prevent unbounded memory growth
    if (_buckets.size > 5000) {
      for (const [k, v] of _buckets.entries()) {
        if (now - v.windowStart >= windowMs) _buckets.delete(k);
      }
    }

    res.set("X-RateLimit-Limit", String(limit));
    res.set("X-RateLimit-Remaining", String(Math.max(0, limit - entry.count)));

    if (entry.count > limit) {
      return res.status(429).json({
        success: false,
        message: "Too many requests. Please slow down and try again shortly.",
      });
    }
    return next();
  };
}
