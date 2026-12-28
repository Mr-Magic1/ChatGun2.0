import { useEffect, useRef, useState } from "react";
import {
  createDbProfile,
  deleteDbProfile,
  getErrorMessage,
  lockDbProfile,
  testDbProfile,
  unlockDbProfile,
} from "../utils/axios.jsx";
import { CheckIcon, CloseIcon, PlusIcon, TrashIcon } from "./Icons.jsx";
import ConfirmAction from "./ui/ConfirmAction.jsx";

function getBadgeStyle(profile) {
  if (!profile) {
    return {
      pill: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
      dot: "bg-emerald-500",
      text: "LOCAL",
    };
  }
  const isAtlas = profile.mode === "atlas";
  const prefix = isAtlas ? "ATLAS " : "";
  if (profile.env === "prod") {
    if (profile.write_unlocked) {
      return {
        pill: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/50 dark:bg-amber-500/20 dark:text-amber-200",
        dot: "bg-amber-500",
        text: `${prefix}PROD · UNLOCKED`,
      };
    }
    return {
      pill: "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
      dot: "bg-rose-500",
      text: `${prefix}PROD${profile.policy === "read_only_locked" ? " · RO" : ""}`,
    };
  }
  if (profile.env === "staging") {
    return {
      pill: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
      dot: "bg-amber-500",
      text: `${prefix}STAGING`,
    };
  }
  return {
    pill: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
    dot: "bg-emerald-500",
    text: profile.label?.toUpperCase() === "LOCAL MONGODB" ? "LOCAL" : profile.label.toUpperCase().slice(0, 18),
  };
}

export default function DbProfileSwitcher({
  profiles,
  activeProfileId,
  authUser,
  onSelectProfile,
  onProfilesChanged,
  toast,
}) {
  const [open, setOpen] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [unlockTarget, setUnlockTarget] = useState(null);
  const [testingId, setTestingId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    profile_id: "",
    label: "",
    env: "staging",
    uri: "",
    default_db: "",
    policy: "hitl_writes",
    max_query_limit: 100,
  });
  const [unlockForm, setUnlockForm] = useState({
    confirm: false,
    password: "",
    confirm_text: "",
    minutes: 15,
  });
  const [unlockError, setUnlockError] = useState("");
  const [unlockBusy, setUnlockBusy] = useState(false);

  const menuRef = useRef(null);
  const active = profiles.find((p) => p.profile_id === activeProfileId) || profiles[0];
  const badge = getBadgeStyle(active);
  const requiresPassword = Boolean(authUser && !authUser.is_dev_user);

  useEffect(() => {
    if (!open) return undefined;
    const onClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onClick);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const handleTest = async (profileId) => {
    setTestingId(profileId);
    try {
      const res = await testDbProfile(profileId);
      if (res.ok) {
        toast?.(
          `${profileId} connected (${res.latency_ms} ms${res.server_version ? `, v${res.server_version}` : ""}).`,
          { tone: "success" }
        );
      } else {
        toast?.(`${profileId} failed: ${res.error || "unreachable"}`, { tone: "error" });
      }
    } catch (err) {
      toast?.(getErrorMessage(err, `Failed to test ${profileId}`), { tone: "error" });
    } finally {
      setTestingId(null);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setFormError("");
    setSaving(true);
    try {
      const created = await createDbProfile({
        ...form,
        policy: form.env === "prod" ? "read_only_locked" : form.policy,
      });
      await onProfilesChanged?.();
      onSelectProfile?.(created.profile_id);
      setShowAdd(false);
      setForm({
        profile_id: "",
        label: "",
        env: "staging",
        uri: "",
        default_db: "",
        policy: "hitl_writes",
        max_query_limit: 100,
      });
      toast?.(`Saved profile "${created.label}" (URI encrypted in Vault).`, { tone: "success" });
    } catch (err) {
      setFormError(getErrorMessage(err, "Could not create profile."));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (profileId) => {
    try {
      await deleteDbProfile(profileId);
      setConfirmDeleteId(null);
      await onProfilesChanged?.();
      if (activeProfileId === profileId) onSelectProfile?.("local");
      toast?.(`Deleted profile "${profileId}".`, { tone: "info" });
    } catch (err) {
      toast?.(getErrorMessage(err, "Could not delete profile."), { tone: "error" });
    }
  };

  const handleLockNow = async (profileId) => {
    try {
      await lockDbProfile(profileId);
      await onProfilesChanged?.();
      toast?.(`Re-locked writes on "${profileId}".`, { tone: "info" });
    } catch (err) {
      toast?.(getErrorMessage(err, "Could not lock profile."), { tone: "error" });
    }
  };

  const handleUnlockSubmit = async (e) => {
    e.preventDefault();
    if (!unlockTarget) return;
    setUnlockError("");
    setUnlockBusy(true);
    try {
      await unlockDbProfile(unlockTarget.profile_id, {
        confirm: unlockForm.confirm,
        password: unlockForm.password,
        confirm_text: unlockForm.confirm_text,
        minutes: Number(unlockForm.minutes) || 15,
      });
      await onProfilesChanged?.();
      toast?.(
        `Unlocked writes on "${unlockTarget.profile_id}" for ${unlockForm.minutes} min (HITL still required).`,
        { tone: "warning" }
      );
      setUnlockTarget(null);
      setUnlockForm({ confirm: false, password: "", confirm_text: "", minutes: 15 });
    } catch (err) {
      setUnlockError(getErrorMessage(err, "Could not unlock profile writes."));
    } finally {
      setUnlockBusy(false);
    }
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Switch MongoDB connection profile"
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-wide transition hover:opacity-90 cursor-pointer ${badge.pill}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
        <span className="max-w-36 truncate">{badge.text}</span>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-2 w-80 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              MongoDB Connection Profile
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Bound to this chat. URIs stay encrypted in Vault.
            </p>
          </div>

          <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
            {profiles.map((p) => {
              const pStyle = getBadgeStyle(p);
              const isSelected = p.profile_id === (active?.profile_id || "local");
              return (
                <li key={p.profile_id} className="p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectProfile?.(p.profile_id);
                        setOpen(false);
                      }}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${pStyle.dot}`} />
                        <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {p.label}
                        </span>
                        {isSelected && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600" />}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {p.masked_uri}
                      </p>
                    </button>
                    <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-bold ${pStyle.pill}`}>
                      {p.env.toUpperCase()}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleTest(p.profile_id)}
                      disabled={testingId === p.profile_id}
                      className="rounded border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {testingId === p.profile_id ? "Pinging..." : "Test"}
                    </button>

                    {p.policy === "read_only_locked" && !p.write_unlocked && (
                      <button
                        type="button"
                        onClick={() => {
                          setUnlockTarget(p);
                          setUnlockError("");
                          setOpen(false);
                        }}
                        className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 cursor-pointer"
                      >
                        Unlock Writes
                      </button>
                    )}

                    {p.write_unlocked && (
                      <button
                        type="button"
                        onClick={() => handleLockNow(p.profile_id)}
                        className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 cursor-pointer"
                      >
                        Lock Now
                      </button>
                    )}

                    {!p.is_builtin && (
                      <div className="ml-auto">
                        {confirmDeleteId === p.profile_id ? (
                          <ConfirmAction
                            onConfirm={() => handleDelete(p.profile_id)}
                            onCancel={() => setConfirmDeleteId(null)}
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(p.profile_id)}
                            aria-label={`Delete profile ${p.label}`}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400 cursor-pointer"
                          >
                            <TrashIcon className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="border-t border-slate-200 p-2 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                setFormError("");
                setShowAdd(true);
                setOpen(false);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
            >
              <PlusIcon />
              Add MongoDB / Atlas Profile
            </button>
          </div>
        </div>
      )}

      {/* Add Profile Modal */}
      {showAdd && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
          onClick={() => setShowAdd(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Add MongoDB profile"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Add MongoDB / Atlas Profile
              </h3>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                aria-label="Close modal"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <CloseIcon />
              </button>
            </div>

            <form onSubmit={handleCreate} className="mt-4 space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  value={form.profile_id}
                  onChange={(e) => setForm((f) => ({ ...f, profile_id: e.target.value }))}
                  placeholder="ID (e.g. atlas-staging)"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <input
                  required
                  value={form.label}
                  onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                  placeholder="Label (e.g. Atlas Staging)"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>

              <input
                required
                type="password"
                value={form.uri}
                onChange={(e) => setForm((f) => ({ ...f, uri: e.target.value }))}
                placeholder="mongodb+srv://user:pass@cluster.mongodb.net/dbname"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={form.env}
                  onChange={(e) => {
                    const env = e.target.value;
                    setForm((f) => ({
                      ...f,
                      env,
                      policy: env === "prod" ? "read_only_locked" : "hitl_writes",
                    }));
                  }}
                  aria-label="Environment"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="local">Local</option>
                  <option value="staging">Atlas Staging</option>
                  <option value="prod">Atlas Production (Locked)</option>
                </select>
                <input
                  value={form.default_db}
                  onChange={(e) => setForm((f) => ({ ...f, default_db: e.target.value }))}
                  placeholder="Default DB (optional)"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>

              {form.env === "prod" && (
                <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
                  Production profiles default to <strong>read_only_locked</strong>. Writes are blocked server-side until explicitly unlocked for a timed window.
                </p>
              )}

              {formError && (
                <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
                  {formError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                >
                  {saving ? "Encrypting..." : "Save Profile"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Unlock Timed Write Window Modal */}
      {unlockTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
          onClick={() => setUnlockTarget(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Unlock production writes"
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-rose-200 bg-white p-5 shadow-2xl dark:border-rose-500/40 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-300">
              Temporarily Unlock Writes
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
              Enable HITL-gated writes on <strong>{unlockTarget.label}</strong> (
              <code>{unlockTarget.profile_id}</code>). Every write still requires explicit approval.
            </p>

            <form onSubmit={handleUnlockSubmit} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                  Window duration
                </label>
                <select
                  value={unlockForm.minutes}
                  onChange={(e) => setUnlockForm((f) => ({ ...f, minutes: Number(e.target.value) }))}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value={5}>5 minutes</option>
                  <option value={15}>15 minutes</option>
                  <option value={30}>30 minutes</option>
                  <option value={60}>60 minutes</option>
                </select>
              </div>

              {requiresPassword ? (
                <input
                  required
                  type="password"
                  value={unlockForm.password}
                  onChange={(e) => setUnlockForm((f) => ({ ...f, password: e.target.value }))}
                  placeholder="Re-enter your account password"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              ) : (
                <input
                  required
                  type="text"
                  value={unlockForm.confirm_text}
                  onChange={(e) => setUnlockForm((f) => ({ ...f, confirm_text: e.target.value }))}
                  placeholder={`Type "${unlockTarget.profile_id}" to confirm`}
                  className="w-full rounded-lg border border-rose-200 bg-slate-50 px-3 py-2 font-mono text-slate-900 dark:border-rose-500/40 dark:bg-slate-800 dark:text-slate-100"
                />
              )}

              <label className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={unlockForm.confirm}
                  onChange={(e) => setUnlockForm((f) => ({ ...f, confirm: e.target.checked }))}
                  className="mt-0.5 accent-rose-600"
                />
                I understand writes will remain HITL-gated and will auto-lock when the timer expires.
              </label>

              {unlockError && (
                <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
                  {unlockError}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setUnlockTarget(null)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-slate-700 dark:border-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={unlockBusy || !unlockForm.confirm}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 font-medium text-white hover:bg-rose-700 disabled:opacity-45 cursor-pointer"
                >
                  {unlockBusy ? "Unlocking..." : "Unlock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
