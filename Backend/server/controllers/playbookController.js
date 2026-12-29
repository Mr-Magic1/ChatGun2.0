import * as playbooks from "../services/playbookService.js";

export async function listPlaybooks(req, res) {
  const items = await playbooks.listPlaybooks(req.userId);
  res.json({ success: true, count: items.length, playbooks: items });
}

export async function getPlaybook(req, res) {
  const doc = await playbooks.getPlaybook(req.userId, req.params.playbookId);
  res.json({ success: true, playbook: playbooks.formatPlaybook(doc) });
}

export async function createPlaybook(req, res) {
  const playbook = await playbooks.createPlaybook(req.userId, req.body || {});
  res.status(201).json({ success: true, playbook });
}

export async function updatePlaybook(req, res) {
  const playbook = await playbooks.updatePlaybook(req.userId, req.params.playbookId, req.body || {});
  res.json({ success: true, playbook });
}

export async function deletePlaybook(req, res) {
  const result = await playbooks.deletePlaybook(req.userId, req.params.playbookId);
  res.json({ success: true, ...result });
}

export async function startRun(req, res) {
  const result = await playbooks.startRun(req.userId, req.params.playbookId, req.body || {});
  res.status(201).json({ success: true, ...result });
}

export async function updateRun(req, res) {
  const playbook = await playbooks.updateRun(
    req.userId,
    req.params.playbookId,
    req.params.runId,
    req.body || {}
  );
  res.json({ success: true, playbook });
}
