import { useCallback, useEffect, useState } from "react";
import {
  bulkRejectDbWrites,
  deleteVaultSecret,
  downloadAuditReport,
  fetchDbApprovals,
  fetchDiagnostics,
  fetchVaultSecrets,
  getErrorMessage,
  saveVaultSecret,
} from "../utils/axios.jsx";
import DbApprovalCard from "./DbApprovalCard.jsx";
import {
  BrainIcon,
  MonitorIcon,
  MoonIcon,
  PlaybookIcon,
  PlugIcon,
  RefreshIcon,
  ShieldIcon,
  SunIcon,
} from "./Icons.jsx";
import ConfirmAction from "./ui/ConfirmAction.jsx";
import EmptyState from "./ui/EmptyState.jsx";
import StatusBadge from "./ui/StatusBadge.jsx";

export function ApprovalsView({ onApprove, onReject, onRollback, onCountChange }) {
  const [filter, setFilter] = useState("pending");
  const [riskFilter, setRiskFilter] = useState("ALL");
  const [serverFilter, setServerFilter] = useState("all");
  const [profileFilter, setProfileFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [exporting, setExporting] = useState(null);
  const [approvals, setApprovals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const buildParams = useCallback(() => {
    const params = { status: filter, limit: 100 };
    if (riskFilter !== "ALL") params.risk = riskFilter;
    if (serverFilter !== "all") params.mcp_server = serverFilter;
    if (profileFilter !== "all") params.profile_id = profileFilter;
    return params;
  }, [filter, riskFilter, serverFilter, profileFilter]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetchDbApprovals(buildParams());
      const list = res.approvals || [];
      setApprovals(list);
      setSelectedIds([]);
      if (filter === "pending" && riskFilter === "ALL" && serverFilter === "all" && profileFilter === "all") {
        onCountChange?.(list.length);
      } else {
        fetchDbApprovals("pending", 100)
          .then((p) => onCountChange?.((p.approvals || []).length))
          .catch(() => {});
      }
    } catch (err) {
      setError(getErrorMessage(err, "Could not load HITL approvals."));
    } finally {
      setLoading(false);
    }
  }, [buildParams, filter, riskFilter, serverFilter, profileFilter, onCountChange]);

  useEffect(() => {
    let cancelled = false;
    fetchDbApprovals(buildParams())
      .then((res) => {
        if (cancelled) return;
        const list = res.approvals || [];
        setApprovals(list);
        setSelectedIds([]);
        setError("");
        if (filter === "pending" && riskFilter === "ALL" && serverFilter === "all" && profileFilter === "all") {
          onCountChange?.(list.length);
        } else {
          fetchDbApprovals("pending", 100)
            .then((p) => !cancelled && onCountChange?.((p.approvals || []).length))
            .catch(() => {});
        }
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Could not load HITL approvals."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [buildParams, filter, riskFilter, serverFilter, profileFilter, onCountChange]);

  const handleApproveAndRefresh = async (approvalId, opts) => {
    const res = await onApprove(approvalId, opts);
    await load();
    return res;
  };

  const handleRejectAndRefresh = async (approvalId, note) => {
    const res = await onReject(approvalId, note);
    await load();
    return res;
  };

  const handleRollbackAndRefresh = async (approvalId) => {
    const res = await onRollback?.(approvalId);
    await load();
    return res;
  };

  const handleBulkReject = async () => {
    if (!selectedIds.length || bulkBusy) return;
    setBulkBusy(true);
    setError("");
    try {
      await bulkRejectDbWrites(selectedIds, "Bulk rejected from Approvals Inbox");
      await load();
    } catch (err) {
      setError(getErrorMessage(err, "Could not bulk reject selected approvals."));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExport = async (fmt) => {
    setExporting(fmt);
    setError("");
    try {
      await downloadAuditReport(fmt, {
        ...(serverFilter !== "all" ? { mcp_server: serverFilter } : {}),
        ...(profileFilter !== "all" ? { profile_id: profileFilter } : {}),
      });
    } catch (err) {
      setError(getErrorMessage(err, `Could not export audit ${fmt.toUpperCase()}.`));
    } finally {
      setExporting(null);
    }
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const pendingVisible = approvals.filter((a) => a.status === "pending");
  const profilesSeen = Array.from(
    new Set([
      ...approvals.map((a) => a.profile_id || "local"),
      ...(profileFilter && profileFilter !== "all" ? [profileFilter] : []),
    ])
  );
  const serversSeen = Array.from(
    new Set([
      ...approvals.map((a) => a.mcp_server || "mongodb"),
      ...(serverFilter && serverFilter !== "all" ? [serverFilter] : []),
    ])
  );

  return (
    <div className="flex h-full flex-col bg-slate-50 dark:bg-slate-950">
      <div className="space-y-3 border-b border-slate-200 bg-white px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Approvals Inbox
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Cross-thread Action Firewall queue, rollback snapshots, and compliance audit exports.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleExport("csv")}
              disabled={Boolean(exporting)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
            >
              {exporting === "csv" ? "Exporting..." : "Export CSV"}
            </button>
            <button
              type="button"
              onClick={() => handleExport("pdf")}
              disabled={Boolean(exporting)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
            >
              {exporting === "pdf" ? "Exporting..." : "Export PDF"}
            </button>
            <button
              type="button"
              onClick={load}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
            {[
              ["pending", "Pending"],
              ["executed", "Executed"],
              ["rejected", "Rejected"],
              ["expired", "Expired"],
              ["all", "All"],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                  filter === id
                    ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-slate-100"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={riskFilter}
            onChange={(e) => setRiskFilter(e.target.value)}
            aria-label="Filter by risk"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="ALL">All Risks</option>
            <option value="LOW">LOW</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="HIGH">HIGH</option>
            <option value="CRITICAL">CRITICAL</option>
          </select>

          <select
            value={serverFilter}
            onChange={(e) => setServerFilter(e.target.value)}
            aria-label="Filter by MCP server"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="all">All Servers</option>
            {Array.from(new Set(["mongodb", ...serversSeen])).map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <select
            value={profileFilter}
            onChange={(e) => setProfileFilter(e.target.value)}
            aria-label="Filter by profile"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="all">All Profiles</option>
            {Array.from(new Set(["local", ...profilesSeen])).map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>

          {pendingVisible.length > 0 && (
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.length === pendingVisible.length
                      ? []
                      : pendingVisible.map((a) => a.approval_id)
                  )
                }
                className="text-[11px] font-medium text-slate-600 hover:underline dark:text-slate-300 cursor-pointer"
              >
                {selectedIds.length === pendingVisible.length ? "Clear all" : "Select all pending"}
              </button>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleBulkReject}
                  disabled={bulkBusy}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                >
                  {bulkBusy ? "Rejecting..." : `Reject Selected (${selectedIds.length})`}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-3xl space-y-3">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-3">
              <div className="h-32 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
              <div className="h-32 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
            </div>
          ) : approvals.length === 0 ? (
            <EmptyState
              icon={<ShieldIcon className="h-5 w-5" />}
              title={filter === "pending" ? "No pending approvals" : "No matching approval records"}
              description="All writes stay paused until explicitly approved here, inline in chat, or via approve_cli.py."
            />
          ) : (
            approvals.map((approval) => (
              <div
                key={approval.approval_id}
                className="flex items-start gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
              >
                {approval.status === "pending" && (
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(approval.approval_id)}
                    onChange={() => toggleSelect(approval.approval_id)}
                    aria-label={`Select approval ${approval.approval_id}`}
                    className="ml-1 mt-4 h-4 w-4 accent-slate-900 dark:accent-slate-100"
                  />
                )}
                <div className="min-w-0 flex-1 px-1 pb-1">
                  <DbApprovalCard
                    approval={approval}
                    onApprove={handleApproveAndRefresh}
                    onReject={handleRejectAndRefresh}
                    onRollback={handleRollbackAndRefresh}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function SettingsView({
  theme,
  onSetTheme,
  backendOnline,
  authMode,
  authUser,
  onOpenAuth,
  onLogout,
}) {
  const [diagnostics, setDiagnostics] = useState(null);
  const [secrets, setSecrets] = useState([]);
  const [vaultError, setVaultError] = useState("");
  const [savingSecret, setSavingSecret] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState(null);
  const [secretForm, setSecretForm] = useState({
    key_name: "",
    label: "",
    category: "mongodb",
    value: "",
  });

  useEffect(() => {
    let cancelled = false;
    fetchDiagnostics()
      .then((res) => !cancelled && setDiagnostics(res))
      .catch(() => {});
    fetchVaultSecrets()
      .then((list) => !cancelled && setSecrets(list))
      .catch((err) => !cancelled && setVaultError(getErrorMessage(err, "Could not load vault")));
    return () => {
      cancelled = true;
    };
  }, [authUser]);

  const handleSaveSecret = async (e) => {
    e.preventDefault();
    setVaultError("");
    setSavingSecret(true);
    try {
      await saveVaultSecret(secretForm);
      setSecretForm({ key_name: "", label: "", category: "mongodb", value: "" });
      setSecrets(await fetchVaultSecrets());
    } catch (err) {
      setVaultError(getErrorMessage(err, "Could not save secret"));
    } finally {
      setSavingSecret(false);
    }
  };

  const handleDeleteSecret = async (keyName) => {
    setVaultError("");
    try {
      await deleteVaultSecret(keyName);
      setConfirmDeleteKey(null);
      setSecrets((prev) => prev.filter((s) => s.key_name !== keyName));
    } catch (err) {
      setVaultError(getErrorMessage(err, "Could not delete secret"));
    }
  };

  const statusVariant =
    backendOnline === true ? "online" : backendOnline === false ? "offline" : "connecting";
  const statusText =
    backendOnline === true
      ? "Connected"
      : backendOnline === false
        ? "Offline"
        : "Connecting...";

  return (
    <div className="flex h-full flex-col bg-slate-50 dark:bg-slate-950">
      <div className="border-b border-slate-200 bg-white px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Settings</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Appearance, session auth, encrypted secrets vault, and diagnostics.
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-2xl space-y-4">
          {/* Appearance */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Appearance
            </h3>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {[
                { id: "light", label: "Light", Icon: SunIcon },
                { id: "dark", label: "Dark", Icon: MoonIcon },
                { id: "system", label: "System", Icon: MonitorIcon },
              ].map(({ id, label, Icon }) => {
                const active = theme === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onSetTheme(id)}
                    className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium transition cursor-pointer ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Auth Session */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Account &amp; Session
                </h3>
                <p className="mt-1 text-xs text-slate-700 dark:text-slate-200">
                  {authUser
                    ? `${authUser.name || "User"} (${authUser.email || authUser.user_id})`
                    : "Not signed in"}
                </p>
              </div>
              <StatusBadge variant={authMode === "required" ? "HIGH" : "online"} dot>
                AUTH_MODE: {authMode || "dev"}
              </StatusBadge>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {authUser && !authUser.is_dev_user ? (
                <button
                  type="button"
                  onClick={onLogout}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                >
                  Sign Out
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
                >
                  Sign In / Create Account
                </button>
              )}
            </div>
          </section>

          {/* Encrypted Secrets Vault */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Encrypted Secrets Vault (AES-256-GCM)
            </h3>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Store MongoDB Atlas URIs, API keys, and tokens encrypted at rest. Raw values are never sent back to the browser or LLM.
            </p>

            {vaultError && (
              <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
                {vaultError}
              </p>
            )}

            <form onSubmit={handleSaveSecret} className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                value={secretForm.key_name}
                onChange={(e) => setSecretForm((f) => ({ ...f, key_name: e.target.value }))}
                placeholder="Key name (e.g. mongo/atlas-staging)"
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
              <select
                value={secretForm.category}
                onChange={(e) => setSecretForm((f) => ({ ...f, category: e.target.value }))}
                aria-label="Secret category"
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="mongodb">MongoDB URI</option>
                <option value="atlas_api">Atlas Admin API</option>
                <option value="github">GitHub Token</option>
                <option value="ai">AI Provider Key</option>
                <option value="oauth">OAuth Secret</option>
                <option value="other">Other</option>
              </select>
              <input
                type="text"
                value={secretForm.label}
                onChange={(e) => setSecretForm((f) => ({ ...f, label: e.target.value }))}
                placeholder="Friendly label (optional)"
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
              <input
                type="password"
                required
                value={secretForm.value}
                onChange={(e) => setSecretForm((f) => ({ ...f, value: e.target.value }))}
                placeholder="Secret value (encrypted on save)"
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={savingSecret}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
                >
                  {savingSecret ? "Encrypting..." : "Save Encrypted Secret"}
                </button>
              </div>
            </form>

            {secrets.length > 0 && (
              <ul className="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {secrets.map((sec) => (
                  <li
                    key={sec.key_name}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-slate-100">
                        {sec.label}{" "}
                        <span className="font-mono text-[10px] text-slate-400">
                          ({sec.key_name})
                        </span>
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {sec.masked_preview}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge variant="neutral">{sec.category}</StatusBadge>
                      {confirmDeleteKey === sec.key_name ? (
                        <ConfirmAction
                          onConfirm={() => handleDeleteSecret(sec.key_name)}
                          onCancel={() => setConfirmDeleteKey(null)}
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(sec.key_name)}
                          className="rounded px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/15 cursor-pointer"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* MongoDB Atlas Setup Helper */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              MongoDB Atlas Setup Checklist
            </h3>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Follow these steps before adding an Atlas staging or production profile in the chat header switcher.
            </p>
            <ul className="mt-3 space-y-2 text-xs text-slate-700 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span>
                  <strong>Least-privilege DB user:</strong> grant only <code>read</code> (for read-only prod) or <code>readWrite</code> on your target database — avoid <code>atlasAdmin</code> on query profiles.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                <span>
                  <strong>IP Allowlist:</strong> add your dev/server IP CIDR (<code>/32</code>) in Atlas Network Access. Avoid opening <code>0.0.0.0/0</code> on production clusters.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500" />
                <span>
                  <strong>Optional Atlas Admin API:</strong> store programmatic keys in the Vault above using the quick-fill keys below:
                </span>
              </li>
            </ul>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {[
                { key_name: "atlas/public_key", label: "Atlas Public Key", category: "atlas_api" },
                { key_name: "atlas/private_key", label: "Atlas Private Key", category: "atlas_api" },
                { key_name: "atlas/project_id", label: "Atlas Project ID", category: "atlas_api" },
              ].map((preset) => (
                <button
                  key={preset.key_name}
                  type="button"
                  onClick={() =>
                    setSecretForm((prev) => ({
                      ...prev,
                      key_name: preset.key_name,
                      label: preset.label,
                      category: preset.category,
                    }))
                  }
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[10px] text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                >
                  + {preset.key_name}
                </button>
              ))}
            </div>
          </section>

          {/* Connections & Diagnostics */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Connections &amp; Environment Diagnostics
            </h3>
            <div className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 dark:border-slate-800 dark:bg-slate-800/60">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  AI Service &amp; Gateway
                </span>
                <StatusBadge variant={statusVariant} dot>
                  {statusText}
                </StatusBadge>
              </div>
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 dark:border-slate-800 dark:bg-slate-800/60">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  Storage Provider
                </span>
                <StatusBadge variant="neutral">
                  {diagnostics?.storage_provider || "cloudinary"}
                </StatusBadge>
              </div>
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 dark:border-slate-800 dark:bg-slate-800/60">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  Active Database Profile
                </span>
                <StatusBadge variant="online" dot>
                  Local MongoDB
                </StatusBadge>
              </div>
            </div>

            {diagnostics?.env_checks && (
              <div className="mt-3 grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-3">
                {Object.entries(diagnostics.env_checks).map(([key, ok]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-1 rounded-lg border border-slate-200 px-2 py-1 dark:border-slate-800"
                  >
                    <code className="truncate text-[10px] text-slate-600 dark:text-slate-300">
                      {key}
                    </code>
                    <span
                      className={`shrink-0 font-semibold ${
                        ok
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {ok ? "OK" : "Unset"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Shortcuts */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Keyboard Shortcuts
            </h3>
            <ul className="mt-3 space-y-2 text-xs text-slate-700 dark:text-slate-300">
              {[
                ["Open Command Palette", "Ctrl + K"],
                ["Start New Chat", "Ctrl + Shift + N"],
                ["Send Message", "Enter"],
                ["New Line in Composer", "Shift + Enter"],
                ["Close Modal / Palette", "Esc"],
              ].map(([label, keys]) => (
                <li key={label} className="flex items-center justify-between">
                  <span>{label}</span>
                  <kbd className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    {keys}
                  </kbd>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

const UPCOMING_META = {
  memory: {
    title: "Long-Term Memory Manager",
    phase: "Phase 3",
    Icon: BrainIcon,
    description:
      "Inspect, edit, pin, export, and privacy-scope durable facts, domain glossary rules, and workflow preferences across all threads.",
  },
  playbooks: {
    title: "Saved Playbooks",
    phase: "Phase 5",
    Icon: PlaybookIcon,
    description:
      "Turn verified multi-step prompts into 1-click reusable apps with form inputs and scheduled HITL-safe briefs.",
  },
  mcp: {
    title: "MCP Server Registry",
    phase: "Phase 5",
    Icon: PlugIcon,
    description:
      "Manage MongoDB Local/Atlas, DuckDB/SQL, GitHub, Scoped Filesystem/Git, Playwright, and productivity MCPs behind one Action Firewall.",
  },
};

export function UpcomingView({ viewId, onBackToChats }) {
  const meta = UPCOMING_META[viewId] || UPCOMING_META.memory;
  const Icon = meta.Icon;
  return (
    <div className="flex h-full items-center justify-center bg-slate-50 p-6 dark:bg-slate-950">
      <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex justify-center">
          <StatusBadge variant="neutral">{meta.phase}</StatusBadge>
        </div>
        <EmptyState
          icon={<Icon className="h-5 w-5" />}
          title={meta.title}
          description={meta.description}
          action={
            <button
              type="button"
              onClick={onBackToChats}
              className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
            >
              Back to Chats
            </button>
          }
        />
      </div>
    </div>
  );
}
