import mongoose from "mongoose";
import ai from "../services/aiService.js";
import { getAuthMode } from "../services/authService.js";
import { getStorageProvider } from "../services/storage.js";
import * as vault from "../services/vault.js";

function envPresent(name) {
  return Boolean((process.env[name] || "").trim());
}

export async function getDiagnostics(_req, res) {
  const provider = getStorageProvider();
  res.json({
    success: true,
    auth_mode: getAuthMode(),
    storage_provider: provider,
    mongo_connected: mongoose.connection.readyState === 1,
    env_checks: {
      MONGO_URI: envPresent("MONGO_URI"),
      AI_SERVICE_URL: envPresent("AI_SERVICE_URL"),
      INTERNAL_API_KEY: envPresent("INTERNAL_API_KEY"),
      AUTH_JWT_SECRET: envPresent("AUTH_JWT_SECRET"),
      VAULT_MASTER_KEY: vault.hasConfiguredVaultKey(),
      CLOUDINARY_CLOUD_NAME: envPresent("CLOUDINARY_CLOUD_NAME"),
      CLOUDINARY_API_KEY: envPresent("CLOUDINARY_API_KEY"),
      CLOUDINARY_API_SECRET: envPresent("CLOUDINARY_API_SECRET"),
    },
  });
}

export async function listVaultSecrets(req, res) {
  const secrets = await vault.listSecretMetadata(req.userId);
  res.json({ success: true, count: secrets.length, secrets });
}

export async function saveVaultSecret(req, res) {
  const secret = await vault.setSecret(req.userId, {
    keyName: req.body?.key_name,
    value: req.body?.value,
    label: req.body?.label,
    category: req.body?.category,
  });
  res.status(201).json({ success: true, secret });
}

export async function removeVaultSecret(req, res) {
  const result = await vault.deleteSecret(req.userId, req.params.keyName);
  res.json({ success: true, ...result });
}

export async function getLlmStatus(_req, res) {
  try {
    const { data } = await ai.get("/llm/status");
    res.json({ success: true, ...data });
  } catch (err) {
    res.status(502).json({
      success: false,
      message: err?.message || "Could not reach AI service for LLM status.",
    });
  }
}
