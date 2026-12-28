import * as memories from "../services/memoryService.js";

export async function list(req, res) {
  const list = await memories.listMemories(req.userId, req.query);
  res.json({ success: true, count: list.length, memories: list });
}

export async function create(req, res) {
  const memory = await memories.createMemory(req.userId, req.body);
  res.status(201).json({ success: true, memory });
}

export async function update(req, res) {
  const memory = await memories.updateMemory(req.userId, req.params.memoryId, req.body);
  res.json({ success: true, memory });
}

export async function remove(req, res) {
  const result = await memories.deleteMemory(req.userId, req.params.memoryId);
  res.json({ success: true, ...result });
}

export async function exportAll(req, res) {
  const bundle = await memories.exportMemories(req.userId);
  res.json({ success: true, ...bundle });
}

export async function importMany(req, res) {
  const result = await memories.importMemories(req.userId, req.body?.memories);
  res.json({ success: true, ...result });
}

export async function clear(req, res) {
  const result = await memories.clearMemories(req.userId, { scope: req.body?.scope });
  res.json({ success: true, ...result });
}

export async function getSettings(req, res) {
  const settings = await memories.getMemorySettings(req.userId);
  res.json({ success: true, settings });
}

export async function updateSettings(req, res) {
  const settings = await memories.updateMemorySettings(req.userId, req.body || {});
  res.json({ success: true, settings });
}
