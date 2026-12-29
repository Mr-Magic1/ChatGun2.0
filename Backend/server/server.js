import "dotenv/config";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import morgan from "morgan";

import dbConnect from "./config/db.js";
import { currentUser } from "./middleware/currentUser.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { createRateLimiter, securityHeaders } from "./middleware/security.js";
import authRoutes from "./routes/authRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import dbRoutes from "./routes/dbRoutes.js";
import fileRoutes from "./routes/fileRoutes.js";
import mcpRegistryRoutes from "./routes/mcpRegistryRoutes.js";
import memoryRoutes from "./routes/memoryRoutes.js";
import playbookRoutes from "./routes/playbookRoutes.js";
import scheduleRoutes from "./routes/scheduleRoutes.js";
import settingsRoutes from "./routes/settingsRoutes.js";
import aiHealthRouter from "./routes/testRoute.js";
import threadRoutes from "./routes/threadRoutes.js";
import traceRoutes from "./routes/traceRoutes.js";
import { startScheduler } from "./services/scheduleService.js";

const PORT = process.env.PORT || 3000;

export const app = express();

const ALLOWED_ORIGINS = new Set(
  [
    process.env.FRONTEND_URL,
    "http://localhost:5173",
    "http://localhost:3000",
    "http://127.0.0.1:5173",
  ]
    .map((o) => String(o || "").trim().replace(/\/+$/, ""))
    .filter(Boolean)
);

app.disable("x-powered-by");
app.use(securityHeaders);
app.use(express.json({ limit: "2mb" }));
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || ALLOWED_ORIGINS.has(origin.replace(/\/+$/, ""))) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  })
);
app.use(cookieParser());
app.use(morgan("dev"));
app.use("/api/auth", createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: "auth" }));
app.use("/api", createRateLimiter({ windowMs: 60_000, max: 240, keyPrefix: "api" }));

app.get("/", (req, res) => {
  return res.json({ status: "OK", service: "ChatGun Gateway Server" });
});

app.use("/api/AI", aiHealthRouter);
app.use("/api/auth", authRoutes);
app.use("/api", currentUser);
app.use("/api/chat", chatRoutes);
app.use("/api/dashboards", dashboardRoutes);
app.use("/api/db", dbRoutes);
app.use("/api/threads", threadRoutes);
app.use("/api/files", fileRoutes);
app.use("/api/mcp", mcpRegistryRoutes);
app.use("/api/memories", memoryRoutes);
app.use("/api/playbooks", playbookRoutes);
app.use("/api/schedules", scheduleRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/traces", traceRoutes);
app.use(errorHandler); // keep last

await dbConnect();

if (process.env.NODE_ENV !== "test") {
  startScheduler();
  app.listen(PORT, () => {
    console.log(`Gateway started at ${PORT}`);
  });
}
