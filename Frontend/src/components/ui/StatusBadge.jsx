const VARIANT_CLASSES = {
  neutral:
    "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
  online:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
  offline:
    "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
  connecting:
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
  LOW: "border-[var(--risk-low-bd)] bg-[var(--risk-low-bg)] text-[var(--risk-low-fg)]",
  MEDIUM:
    "border-[var(--risk-medium-bd)] bg-[var(--risk-medium-bg)] text-[var(--risk-medium-fg)]",
  HIGH: "border-[var(--risk-high-bd)] bg-[var(--risk-high-bg)] text-[var(--risk-high-fg)]",
  CRITICAL:
    "border-[var(--risk-critical-bd)] bg-[var(--risk-critical-bg)] text-[var(--risk-critical-fg)]",
};

export default function StatusBadge({ variant = "neutral", dot = false, children, className = "" }) {
  const dotColor =
    variant === "online"
      ? "bg-emerald-500"
      : variant === "offline"
        ? "bg-rose-500"
        : variant === "connecting"
          ? "bg-amber-400"
          : "bg-slate-400";

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
        VARIANT_CLASSES[variant] || VARIANT_CLASSES.neutral
      } ${className}`}
    >
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />}
      {children}
    </span>
  );
}
