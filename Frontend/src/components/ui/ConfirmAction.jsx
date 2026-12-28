export default function ConfirmAction({
  label = "Delete?",
  confirmLabel = "Confirm",
  busyLabel = "Working...",
  busy = false,
  onConfirm,
  onCancel,
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
        {label}
      </span>
      <button
        type="button"
        onClick={onConfirm}
        disabled={busy}
        className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
      >
        {busy ? busyLabel : confirmLabel}
      </button>
      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 cursor-pointer"
      >
        Cancel
      </button>
    </div>
  );
}
