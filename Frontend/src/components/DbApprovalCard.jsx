import { useState } from "react";
import { fetchApprovalDiff, getErrorMessage } from "../utils/axios.jsx";
import ConfirmAction from "./ui/ConfirmAction.jsx";

const RISK_STYLES = {
  LOW: "border-[var(--risk-low-bd)] bg-[var(--risk-low-bg)] text-[var(--risk-low-fg)]",
  MEDIUM:
    "border-[var(--risk-medium-bd)] bg-[var(--risk-medium-bg)] text-[var(--risk-medium-fg)]",
  HIGH: "border-[var(--risk-high-bd)] bg-[var(--risk-high-bg)] text-[var(--risk-high-fg)]",
  CRITICAL:
    "border-[var(--risk-critical-bd)] bg-[var(--risk-critical-bg)] text-[var(--risk-critical-fg)]",
};

const STATUS_STYLES = {
  executed:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
  approved:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
  executing:
    "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300",
  rejected:
    "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
  rejected_by_human:
    "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
  expired:
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
  failed:
    "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
  rolled_back:
    "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300",
};

const STATUS_LABELS = {
  executed: "Executed",
  approved: "Approved",
  executing: "Executing...",
  rejected: "Rejected",
  rejected_by_human: "Rejected",
  expired: "Expired",
  failed: "Failed",
  rolled_back: "Rolled Back",
};

export default function DbApprovalCard({ approval, onApprove, onReject, onRollback }) {
  const [note, setNote] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [busyAction, setBusyAction] = useState(null);
  const [error, setError] = useState("");
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffData, setDiffData] = useState(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState(false);

  if (!approval?.approval_id) return null;

  const status = approval.rolled_back_at ? "rolled_back" : approval.status || "pending";
  const isPending = status === "pending" || status === "approval_required";
  const isCritical = approval.risk === "CRITICAL";
  const riskClass = RISK_STYLES[approval.risk] || RISK_STYLES.MEDIUM;
  const criticalMismatch = isCritical && confirmId.trim() !== approval.approval_id;
  const canRollback =
    Boolean(approval.has_snapshot) &&
    !approval.rolled_back_at &&
    approval.status === "executed" &&
    Boolean(onRollback);

  const handleApprove = async () => {
    if (busyAction || criticalMismatch || !onApprove) return;
    setError("");
    setBusyAction("approve");
    try {
      await onApprove(approval.approval_id, {
        confirmId: confirmId.trim(),
        note: note.trim(),
      });
    } catch (err) {
      setError(getErrorMessage(err, "Could not approve and execute this write."));
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async () => {
    if (busyAction || !onReject) return;
    setError("");
    setBusyAction("reject");
    try {
      await onReject(approval.approval_id, note.trim());
    } catch (err) {
      setError(getErrorMessage(err, "Could not reject this pending write."));
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleDiff = async () => {
    if (diffOpen) {
      setDiffOpen(false);
      return;
    }
    setDiffOpen(true);
    if (diffData) return;
    setDiffLoading(true);
    setError("");
    try {
      setDiffData(await fetchApprovalDiff(approval.approval_id));
    } catch (err) {
      setError(getErrorMessage(err, "Could not load rollback snapshot diff."));
    } finally {
      setDiffLoading(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (busyAction || !onRollback) return;
    setError("");
    setBusyAction("rollback");
    try {
      await onRollback(approval.approval_id);
      setConfirmRollback(false);
    } catch (err) {
      setError(getErrorMessage(err, "Could not rollback this write."));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase ${riskClass}`}>
            {approval.risk || "MEDIUM"}
          </span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{approval.operation}</span>
          <span className="text-slate-400">on</span>
          <code className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            {approval.database}.{approval.collection}
          </code>
          <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
            {approval.mcp_server || "mongodb"}/{approval.profile_id || approval.preview?.profile_id || "local"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <code className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
            {approval.approval_id}
          </code>
          {!isPending && (
            <span
              className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                STATUS_STYLES[status] || STATUS_STYLES.rejected
              }`}
            >
              {STATUS_LABELS[status] || status}
            </span>
          )}
        </div>
      </div>

      {(approval.preview?.warning || approval.preview?.preflight_warning) && (
        <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
          {approval.preview.warning || approval.preview.preflight_warning}
        </div>
      )}

      <div className="mt-2">
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
          Dry-Run Preview
        </p>
        <pre className="max-h-48 overflow-auto rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] leading-relaxed text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
          {JSON.stringify(approval.preview ?? {}, null, 2)}
        </pre>
      </div>

      {error && (
        <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
          {error}
        </p>
      )}

      {isPending ? (
        <div className="mt-2.5 space-y-2 border-t border-slate-200 pt-2.5 dark:border-slate-700">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional reviewer note (saved in audit log)..."
            disabled={Boolean(busyAction)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500"
          />

          {isCritical && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-rose-700 dark:text-rose-300">
                Critical write: type{" "}
                <code className="rounded bg-rose-50 px-1 py-0.5 font-mono text-[10px] dark:bg-rose-500/20">
                  {approval.approval_id}
                </code>{" "}
                to enable approval
              </label>
              <input
                type="text"
                value={confirmId}
                onChange={(e) => setConfirmId(e.target.value)}
                placeholder={approval.approval_id}
                disabled={Boolean(busyAction)}
                className="w-full rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-rose-300 focus:border-rose-400 focus:outline-none disabled:opacity-60 dark:border-rose-500/40 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-rose-500/60"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleApprove}
              disabled={Boolean(busyAction) || criticalMismatch}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
            >
              {busyAction === "approve" ? "Executing..." : "Approve & Execute"}
            </button>
            <button
              type="button"
              onClick={handleReject}
              disabled={Boolean(busyAction)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              {busyAction === "reject" ? "Rejecting..." : "Reject"}
            </button>
            {approval.expires_at && (
              <span className="ml-auto text-[10px] text-slate-400 dark:text-slate-500">
                Expires {new Date(approval.expires_at).toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-2.5 space-y-2 border-t border-slate-200 pt-2 dark:border-slate-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {approval.decided_by ? `By ${approval.decided_by}` : ""}
              {approval.decided_by && approval.decision_note ? " • " : ""}
              {approval.decision_note ? `Note: ${approval.decision_note}` : ""}
              {approval.correlation_id ? ` • cid:${approval.correlation_id}` : ""}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {approval.has_snapshot && (
                <button
                  type="button"
                  onClick={handleToggleDiff}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                >
                  {diffOpen ? "Hide Diff" : "Before / After Diff"}
                </button>
              )}
              {canRollback && (
                confirmRollback ? (
                  <ConfirmAction
                    label="Revert?"
                    confirmLabel="Restore Snapshot"
                    busyLabel="Reverting..."
                    busy={busyAction === "rollback"}
                    onConfirm={handleConfirmRollback}
                    onCancel={() => setConfirmRollback(false)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmRollback(true)}
                    className="rounded-md border border-violet-300 bg-violet-50 px-2 py-1 text-[11px] font-medium text-violet-700 hover:bg-violet-100 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 cursor-pointer"
                  >
                    Revert Change
                  </button>
                )
              )}
            </div>
          </div>

          {diffOpen && (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              <div className="rounded-lg border border-rose-200 bg-white p-2 dark:border-rose-500/30 dark:bg-slate-950">
                <p className="mb-1 text-[10px] font-semibold uppercase text-rose-600 dark:text-rose-400">
                  Before Mutation {diffData ? `(${diffData.doc_count} doc${diffData.doc_count === 1 ? "" : "s"})` : ""}
                </p>
                <pre className="max-h-48 overflow-auto font-mono text-[10px] text-slate-700 dark:text-slate-200">
                  {diffLoading
                    ? "Loading snapshot..."
                    : JSON.stringify(diffData?.before_docs ?? [], null, 2)}
                </pre>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-white p-2 dark:border-emerald-500/30 dark:bg-slate-950">
                <p className="mb-1 text-[10px] font-semibold uppercase text-emerald-600 dark:text-emerald-400">
                  After Mutation / Result
                </p>
                <pre className="max-h-48 overflow-auto font-mono text-[10px] text-slate-700 dark:text-slate-200">
                  {JSON.stringify(
                    approval.result ?? diffData?.after_summary ?? {},
                    null,
                    2
                  )}
                </pre>
              </div>
            </div>
          )}

          {approval.result && !diffOpen && (
            <pre className="max-h-36 overflow-auto rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
              {JSON.stringify(approval.result, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
