import { useEffect, useMemo, useState } from "react";
import { PlugIcon, PlusIcon, RefreshIcon, TrashIcon } from "../components/Icons.jsx";
import ConfirmAction from "../components/ui/ConfirmAction.jsx";
import EmptyState from "../components/ui/EmptyState.jsx";
import SearchInput from "../components/ui/SearchInput.jsx";
import StatusBadge from "../components/ui/StatusBadge.jsx";
import { useToast } from "../hooks/useToast.js";
import {
  createMcpServer,
  deleteFirewallPolicy,
  deleteMcpServer,
  fetchMcpServerAudit,
  fetchMcpServers,
  fetchMcpServerTools,
  fetchVaultSecrets,
  getErrorMessage,
  pingMcpServer,
  restartMcpServer,
  saveFirewallPolicy,
  updateMcpServer,
} from "../utils/axios.jsx";

const POLICY_MODES = ["DEFAULT", "AUTO", "HITL", "CRITICAL", "BLOCKED"];

const EMPTY_FORM = {
  server_id: "",
  label: "",
  description: "",
  transport: "stdio",
  command: "",
  args: "",
  url: "",
  env_key: "",
  env_vault_key: "",
};

export default function McpRegistryPage() {
  const { toast } = useToast();
  const [servers, setServers] = useState([]);
  const [vaultKeys, setVaultKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("mongodb");
  const [inspectorTab, setInspectorTab] = useState("tools");
  const [tools, setTools] = useState([]);
  const [audit, setAudit] = useState([]);
  const [inspectLoading, setInspectLoading] = useState(true);
  const [toolSearch, setToolSearch] = useState("");
  const [expandedTool, setExpandedTool] = useState(null);
  const [busyMap, setBusyMap] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [creating, setCreating] = useState(false);

  const loadServers = async () => {
    try {
      const [sList, vList] = await Promise.all([
        fetchMcpServers(),
        fetchVaultSecrets().catch(() => []),
      ]);
      setServers(sList);
      setVaultKeys(vList);
      setError("");
    } catch (err) {
      setError(getErrorMessage(err, "Could not load MCP servers."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchMcpServers(),
      fetchVaultSecrets().catch(() => []),
    ])
      .then(([sList, vList]) => {
        if (cancelled) return;
        setServers(sList);
        setVaultKeys(vList);
        setError("");
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Could not load MCP servers."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedId) return undefined;
    const selectedObj = servers.find((s) => s.server_id === selectedId);
    if (selectedObj && !selectedObj.enabled) {
      return undefined;
    }
    let cancelled = false;
    Promise.all([
      fetchMcpServerTools(selectedId).catch(() => []),
      fetchMcpServerAudit(selectedId, 20).catch(() => []),
    ])
      .then(([tList, aList]) => {
        if (cancelled) return;
        setTools(tList);
        setAudit(aList);
      })
      .finally(() => {
        if (!cancelled) setInspectLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, servers]);

  const selectServer = (id) => {
    const obj = servers.find((s) => s.server_id === id);
    if (obj && !obj.enabled) {
      setTools([]);
      setAudit([]);
      setInspectLoading(false);
    } else {
      setInspectLoading(true);
    }
    setSelectedId(id);
    setExpandedTool(null);
  };

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        (t.description || "").toLowerCase().includes(q)
    );
  }, [tools, toolSearch]);

  const setBusy = (key, val) => setBusyMap((p) => ({ ...p, [key]: val }));

  const handlePing = async (serverId) => {
    setBusy(`ping:${serverId}`, true);
    try {
      const res = await pingMcpServer(serverId);
      setServers((prev) =>
        prev.map((s) => (s.server_id === serverId ? { ...s, status: res } : s))
      );
      toast(
        res.connected
          ? `${serverId} OK (${res.latency_ms ?? "—"} ms)`
          : `${serverId} unreachable: ${res.last_error || "error"}`,
        { tone: res.connected ? "success" : "error" }
      );
    } catch (err) {
      toast(getErrorMessage(err, "Ping failed."), { tone: "error" });
    } finally {
      setBusy(`ping:${serverId}`, false);
    }
  };

  const handleRestart = async (serverId) => {
    setBusy(`restart:${serverId}`, true);
    try {
      const res = await restartMcpServer(serverId);
      setServers((prev) =>
        prev.map((s) => (s.server_id === serverId ? { ...s, status: res } : s))
      );
      if (selectedId === serverId) {
        const nextTools = await fetchMcpServerTools(serverId).catch(() => []);
        setTools(nextTools);
      }
      toast(`Restarted ${serverId} (${res.tool_count ?? 0} tools).`, { tone: "success" });
    } catch (err) {
      toast(getErrorMessage(err, "Restart failed."), { tone: "error" });
    } finally {
      setBusy(`restart:${serverId}`, false);
    }
  };

  const handleToggleEnabled = async (srv) => {
    setBusy(`toggle:${srv.server_id}`, true);
    try {
      const updated = await updateMcpServer(srv.server_id, { enabled: !srv.enabled });
      setServers((prev) =>
        prev.map((s) => (s.server_id === srv.server_id ? { ...s, ...updated } : s))
      );
      toast(`${srv.label} ${updated.enabled ? "enabled" : "disabled"}.`, { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not update server state."), { tone: "error" });
    } finally {
      setBusy(`toggle:${srv.server_id}`, false);
    }
  };

  const handleDelete = async (serverId) => {
    try {
      await deleteMcpServer(serverId);
      setServers((prev) => prev.filter((s) => s.server_id !== serverId));
      setConfirmDeleteId(null);
      if (selectedId === serverId) selectServer("mongodb");
      toast(`Removed MCP server '${serverId}'.`, { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Delete failed."), { tone: "error" });
    }
  };

  const handlePolicyChange = async (tool, mode) => {
    try {
      if (mode === "DEFAULT") {
        if (tool.policy_id) await deleteFirewallPolicy(tool.policy_id);
        setTools((prev) =>
          prev.map((t) =>
            t.name === tool.name ? { ...t, policy_mode: "DEFAULT", policy_id: null } : t
          )
        );
      } else {
        const pol = await saveFirewallPolicy({
          mcp_server: selectedId,
          tool_name: tool.name,
          profile_id: "*",
          mode,
        });
        setTools((prev) =>
          prev.map((t) =>
            t.name === tool.name ? { ...t, policy_mode: mode, policy_id: pol?.id || t.policy_id } : t
          )
        );
      }
      toast(`Policy for ${tool.name} -> ${mode}`, { tone: "success" });
    } catch (err) {
      toast(getErrorMessage(err, "Failed to update tool policy."), { tone: "error" });
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setCreating(true);
    setFormError("");
    try {
      const refs =
        form.env_key.trim() && form.env_vault_key.trim()
          ? [{ key: form.env_key.trim(), vault_key: form.env_vault_key.trim() }]
          : [];
      const payload = {
        server_id: form.server_id.trim(),
        label: form.label.trim() || form.server_id.trim(),
        description: form.description.trim(),
        transport: form.transport,
        command: form.command.trim(),
        args: form.args.trim(),
        url: form.url.trim(),
        env_refs: form.transport === "stdio" ? refs : [],
        header_refs: form.transport === "streamable_http" ? refs : [],
      };
      const created = await createMcpServer(payload);
      setServers((prev) => [...prev, created]);
      setForm(EMPTY_FORM);
      setShowAdd(false);
      toast(`Registered MCP server '${created.server_id}'.`, { tone: "success" });
    } catch (err) {
      setFormError(getErrorMessage(err, "Could not register MCP server."));
    } finally {
      setCreating(false);
    }
  };

  const selectedServer = servers.find((s) => s.server_id === selectedId);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
      <div className="border-b border-slate-200 bg-white px-4 py-4 dark:border-slate-800 dark:bg-slate-900 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <PlugIcon className="h-5 w-5 text-slate-800 dark:text-slate-100" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                MCP Server Registry
              </h2>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {servers.length}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Manage stdio &amp; Streamable HTTP MCP servers, Vault secret refs, live health pings, per-tool Action Firewall policies, and audit logs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadServers}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAdd((p) => !p);
                setFormError("");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add MCP Server
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-4">
          {showAdd && (
            <form
              onSubmit={handleCreate}
              className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
            >
              <p className="mb-3 text-xs font-semibold text-slate-900 dark:text-slate-100">
                Register Custom MCP Server
              </p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <input
                  type="text"
                  required
                  value={form.server_id}
                  onChange={(e) => setForm((f) => ({ ...f, server_id: e.target.value }))}
                  placeholder="server_id (e.g. github)"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <input
                  type="text"
                  value={form.label}
                  onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                  placeholder="Display label"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <select
                  value={form.transport}
                  onChange={(e) => setForm((f) => ({ ...f, transport: e.target.value }))}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="stdio">stdio</option>
                  <option value="streamable_http">streamable_http</option>
                </select>
              </div>
              <input
                type="text"
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Short description"
                className="mt-2.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
              {form.transport === "stdio" ? (
                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    required
                    value={form.command}
                    onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
                    placeholder="Command (e.g. python or npx)"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                  <input
                    type="text"
                    value={form.args}
                    onChange={(e) => setForm((f) => ({ ...f, args: e.target.value }))}
                    placeholder="Args (space-separated)"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
              ) : (
                <input
                  type="url"
                  required
                  value={form.url}
                  onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                  placeholder="https://mcp.example.com/mcp"
                  className="mt-2.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              )}
              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  type="text"
                  value={form.env_key}
                  onChange={(e) => setForm((f) => ({ ...f, env_key: e.target.value }))}
                  placeholder={form.transport === "stdio" ? "Optional env var name (e.g. GITHUB_TOKEN)" : "Optional header name (e.g. Authorization)"}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <select
                  value={form.env_vault_key}
                  onChange={(e) => setForm((f) => ({ ...f, env_vault_key: e.target.value }))}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="">Select Vault secret (optional)</option>
                  {vaultKeys.map((v) => (
                    <option key={v.key_name} value={v.key_name}>
                      {v.key_name} ({v.masked_preview})
                    </option>
                  ))}
                </select>
              </div>
              {formError && (
                <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
                  {formError}
                </p>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                >
                  {creating ? "Saving..." : "Register Server"}
                </button>
              </div>
            </form>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </div>
          )}

          {/* Server Cards */}
          {loading ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {[1, 2].map((k) => (
                <div key={k} className="h-32 animate-pulse rounded-2xl bg-white dark:bg-slate-900" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {servers.map((srv) => {
                const connected = Boolean(srv.status?.connected);
                const isSelected = selectedId === srv.server_id;
                const variant = !srv.enabled ? "neutral" : connected ? "online" : "offline";
                return (
                  <div
                    key={srv.server_id}
                    className={`rounded-2xl border bg-white p-4 transition dark:bg-slate-900 ${
                      isSelected
                        ? "border-slate-900 ring-1 ring-slate-900/15 dark:border-slate-100 dark:ring-slate-100/20"
                        : "border-slate-200 dark:border-slate-800"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {srv.label}
                          </span>
                          <StatusBadge variant={variant} dot>
                            {!srv.enabled ? "Disabled" : connected ? "Connected" : "Offline"}
                          </StatusBadge>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {srv.transport}
                          </span>
                          {srv.is_builtin && (
                            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                              built-in
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          {srv.description || srv.command || srv.url}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          <span>Tools: <strong className="text-slate-800 dark:text-slate-200">{srv.status?.tool_count ?? "—"}</strong></span>
                          <span>Latency: <strong className="text-slate-800 dark:text-slate-200">{srv.status?.latency_ms != null ? `${srv.status.latency_ms}ms` : "—"}</strong></span>
                        </div>
                      </div>

                      {!srv.is_builtin && (
                        <button
                          type="button"
                          disabled={busyMap[`toggle:${srv.server_id}`]}
                          onClick={() => handleToggleEnabled(srv)}
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold cursor-pointer ${
                            srv.enabled
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300"
                              : "border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800"
                          }`}
                        >
                          {srv.enabled ? "ON" : "OFF"}
                        </button>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!srv.enabled}
                        onClick={() => selectServer(srv.server_id)}
                        className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                      >
                        Inspect Tools
                      </button>
                      <button
                        type="button"
                        disabled={!srv.enabled || busyMap[`ping:${srv.server_id}`]}
                        onClick={() => handlePing(srv.server_id)}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {busyMap[`ping:${srv.server_id}`] ? "Pinging..." : "Ping"}
                      </button>
                      <button
                        type="button"
                        disabled={!srv.enabled || busyMap[`restart:${srv.server_id}`]}
                        onClick={() => handleRestart(srv.server_id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <RefreshIcon className={`h-3 w-3 ${busyMap[`restart:${srv.server_id}`] ? "animate-spin" : ""}`} />
                        Restart
                      </button>
                      {!srv.is_builtin && (
                        confirmDeleteId === srv.server_id ? (
                          <ConfirmAction
                            label="Remove?"
                            confirmLabel="Remove"
                            onConfirm={() => handleDelete(srv.server_id)}
                            onCancel={() => setConfirmDeleteId(null)}
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(srv.server_id)}
                            className="ml-auto rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/15 cursor-pointer"
                            aria-label={`Remove ${srv.label}`}
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Inspector Panel */}
          {selectedServer && (
            <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {selectedServer.label} Inspector
                  </h3>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {tools.length} tool{tools.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
                  {["tools", "audit"].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setInspectorTab(t)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize cursor-pointer ${
                        inspectorTab === t
                          ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-slate-100"
                          : "text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      {t === "tools" ? "Tools & Policies" : `Recent Audit (${audit.length})`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-4">
                {inspectLoading ? (
                  <p className="py-6 text-center text-xs text-slate-500">Loading server details...</p>
                ) : inspectorTab === "tools" ? (
                  <div className="space-y-3">
                    <SearchInput
                      value={toolSearch}
                      onChange={setToolSearch}
                      placeholder="Filter tools..."
                      className="max-w-xs"
                    />
                    {filteredTools.length === 0 ? (
                      <EmptyState
                        icon={<PlugIcon className="h-5 w-5" />}
                        title="No tools discovered"
                        description="Check that the server is enabled and reachable, then click Restart."
                      />
                    ) : (
                      <div className="space-y-2">
                        {filteredTools.map((tool) => {
                          const isExpanded = expandedTool === tool.name;
                          return (
                            <div
                              key={tool.name}
                              className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <code className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                      {tool.name}
                                    </code>
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                      {tool.usage_count || 0} calls
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                                    {tool.description || "No description."}
                                  </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                  <select
                                    value={tool.policy_mode || "DEFAULT"}
                                    onChange={(e) => handlePolicyChange(tool, e.target.value)}
                                    aria-label={`Policy for ${tool.name}`}
                                    className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                                  >
                                    {POLICY_MODES.map((m) => (
                                      <option key={m} value={m}>
                                        {m}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => setExpandedTool(isExpanded ? null : tool.name)}
                                    className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
                                  >
                                    {isExpanded ? "Hide Schema" : "Schema"}
                                  </button>
                                </div>
                              </div>
                              {isExpanded && (
                                <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[10px] text-sky-200">
                                  {JSON.stringify(tool.input_schema || {}, null, 2)}
                                </pre>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : audit.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">
                    No recent firewall audit events recorded for {selectedServer.label}.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-max border-collapse text-left text-xs">
                      <thead className="border-b border-slate-200 text-[10px] uppercase text-slate-500 dark:border-slate-800">
                        <tr>
                          <th className="py-2 pr-3">Time</th>
                          <th className="py-2 pr-3">Event</th>
                          <th className="py-2 pr-3">Risk</th>
                          <th className="py-2 pr-3">Operation</th>
                          <th className="py-2 pr-3">Actor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {audit.map((entry, idx) => (
                          <tr key={entry.id || idx}>
                            <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">
                              {entry.created_at ? new Date(entry.created_at).toLocaleString() : "—"}
                            </td>
                            <td className="py-2 pr-3 font-medium">{entry.event}</td>
                            <td className="py-2 pr-3">
                              {entry.risk ? <StatusBadge variant={entry.risk}>{entry.risk}</StatusBadge> : "—"}
                            </td>
                            <td className="py-2 pr-3 font-mono text-[11px]">{entry.operation || "—"}</td>
                            <td className="py-2 pr-3 text-[11px] text-slate-500">{entry.actor || entry.user_id || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
