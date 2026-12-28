import { useCallback, useEffect, useRef, useState } from "react";
import { ToastContext } from "../../hooks/useToast.js";
import { CloseIcon } from "../Icons.jsx";

const TONE_CLASSES = {
  success:
    "border-emerald-200 bg-white text-emerald-800 dark:border-emerald-500/40 dark:bg-slate-900 dark:text-emerald-300",
  error:
    "border-rose-200 bg-white text-rose-800 dark:border-rose-500/40 dark:bg-slate-900 dark:text-rose-300",
  warning:
    "border-amber-200 bg-white text-amber-800 dark:border-amber-500/40 dark:bg-slate-900 dark:text-amber-300",
  info:
    "border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100",
};

export default function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const timersRef = useRef(new Map());

  const dismiss = useCallback((id) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (message, { tone = "info", duration = 3200, action = null } = {}) => {
      if (!message) return;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setItems((prev) => [...prev.slice(-3), { id, message, tone, action }]);
      if (duration > 0) {
        const timer = window.setTimeout(() => dismiss(id), duration);
        timersRef.current.set(id, timer);
      }
    },
    [dismiss]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-full max-w-xs flex-col gap-2 px-4 sm:px-0"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={`pointer-events-auto flex items-start justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg transition ${
              TONE_CLASSES[item.tone] || TONE_CLASSES.info
            }`}
          >
            <span className="flex-1 leading-snug">{item.message}</span>
            {item.action?.label && (
              <button
                type="button"
                onClick={() => {
                  const fn = item.action.onClick;
                  dismiss(item.id);
                  fn?.();
                }}
                className="shrink-0 rounded-md border border-current/25 px-2 py-0.5 text-[11px] font-semibold transition hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                {item.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="shrink-0 rounded p-0.5 opacity-60 transition hover:opacity-100 cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
