import express from "express";
import * as auth from "../controllers/authController.js";
import { currentUser } from "../middleware/currentUser.js";

const router = express.Router();

router.get("/config", auth.getConfig);
router.post("/register", auth.register);
router.post("/login", auth.login);
router.post("/refresh", auth.refresh);
router.post("/logout", auth.logout);
router.get("/me", currentUser, auth.me);

export default router;
