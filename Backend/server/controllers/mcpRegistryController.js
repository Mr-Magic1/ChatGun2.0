import * as registry from "../services/mcpRegistryService.js";

export async function list(req, res) {
  const servers = await registry.listServers(req.userId);
  res.json({ success: true, count: servers.length, servers });
}

export async function create(req, res) {
  const server = await registry.createServer(req.userId, req.body || {});
  res.status(201).json({ success: true, server });
}

export async function update(req, res) {
  const server = await registry.updateServer(req.userId, req.params.serverId, req.body || {});
  res.json({ success: true, server });
}

export async function remove(req, res) {
  const result = await registry.deleteServer(req.userId, req.params.serverId);
  res.json({ success: true, ...result });
}

export async function ping(req, res) {
  const result = await registry.pingServer(req.userId, req.params.serverId);
  res.json({ success: true, ...result });
}

export async function restart(req, res) {
  const result = await registry.restartServer(req.userId, req.params.serverId);
  res.json({ success: true, ...result });
}

export async function tools(req, res) {
  const result = await registry.getServerTools(req.userId, req.params.serverId);
  res.json({ success: true, ...result });
}

export async function audit(req, res) {
  const entries = await registry.getServerAudit(
    req.userId,
    req.params.serverId,
    Number(req.query.limit) || 20
  );
  res.json({ success: true, count: entries.length, entries });
}
