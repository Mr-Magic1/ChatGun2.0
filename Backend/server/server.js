import cookieParser from "cookie-parser";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import morgan from "morgan";

import dbConnect from "./config/db.js";
import { currentUser } from "./middleware/currentUser.js";
import { errorHandler } from "./middleware/errorHandler.js";
import chatRoutes from "./routes/chatRoutes.js";
import dbRoutes from "./routes/dbRoutes.js";
import fileRoutes from "./routes/fileRoutes.js";
import aiHealthRouter from "./routes/testRoute.js";
import threadRoutes from "./routes/threadRoutes.js";

dotenv.config();
const PORT = process.env.PORT || 3000;

export const app = express();

app.use(express.json({ limit: "2mb" }));
app.use(
  cors({
    origin: [
      process.env.FRONTEND_URL,
      "http://localhost:5173",
      "http://localhost:3000",
      "http://127.0.0.1:5173"
    ],
    credentials: true
  })
);
app.use(cookieParser());
app.use(morgan("dev"));

app.get("/", (req, res) => {
  return res.json({ status: "OK", service: "ChatGun Gateway Server" });
});

app.use("/api/AI", aiHealthRouter);
app.use("/api", currentUser);
app.use("/api/chat", chatRoutes);
app.use("/api/db", dbRoutes);
app.use("/api/threads", threadRoutes);
app.use("/api/files", fileRoutes);
app.use(errorHandler); // keep last

await dbConnect();

if (process.env.NODE_ENV !== "test") {
  app.listen(PORT, () => {
    console.log(`Gateway started at ${PORT}`);
  });
}
