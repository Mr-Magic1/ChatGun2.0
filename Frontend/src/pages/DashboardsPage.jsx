import { useEffect, useState } from "react";
import DataBlockCard from "../components/DataBlockCard.jsx";
import { ChartIcon, RefreshIcon } from "../components/Icons.jsx";
import EmptyState from "../components/ui/EmptyState.jsx";
import { useToast } from "../hooks/useToast.js";
import {
  deleteDashboardWidget,
  fetchDashboardWidgets,
  getErrorMessage,
  refreshDashboardWidget,
} from "../utils/axios.jsx";

export default function DashboardsPage({ onBackToChats }) {
  const { toast } = useToast();
  const [widgets, setWidgets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshingId, setRefreshingId] = useState(null);
  const [refreshingAll, setRefreshingAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchDashboardWidgets()
      .then((list) => {
        if (!cancelled) {
          setWidgets(list);
          setError("");
        }
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err, "Could not load pinned dashboards."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRefreshOne = async (widgetId) => {
    setRefreshingId(widgetId);
    try {
      const updated = await refreshDashboardWidget(widgetId);
      setWidgets((prev) => prev.map((w) => (w.widget_id === widgetId ? updated : w)));
      toast("Widget refreshed from live data.", { tone: "success" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not refresh widget."), { tone: "error" });
    } finally {
      setRefreshingId(null);
    }
  };

  const handleRefreshAll = async () => {
    if (!widgets.length || refreshingAll) return;
    setRefreshingAll(true);
    let ok = 0;
    try {
      for (const w of widgets) {
        try {
          const updated = await refreshDashboardWidget(w.widget_id);
          setWidgets((prev) => prev.map((x) => (x.widget_id === w.widget_id ? updated : x)));
          ok += 1;
        } catch {
          // continue refreshing remaining widgets
        }
      }
      toast(`Refreshed ${ok}/${widgets.length} widgets.`, { tone: ok === widgets.length ? "success" : "warning" });
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleDelete = async (widgetId) => {
    try {
      await deleteDashboardWidget(widgetId);
      setWidgets((prev) => prev.filter((w) => w.widget_id !== widgetId));
      toast("Widget unpinned.", { tone: "info" });
    } catch (err) {
      toast(getErrorMessage(err, "Could not remove widget."), { tone: "error" });
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
      <div className="border-b border-slate-200 bg-white px-4 py-4 dark:border-slate-800 dark:bg-slate-900 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ChartIcon className="h-5 w-5 text-slate-800 dark:text-slate-100" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Pinned Dashboards
              </h2>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {widgets.length}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Saved read-only MongoDB / DuckDB tables and charts. Click Refresh to re-run the saved query live.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {widgets.length > 0 && (
              <button
                type="button"
                disabled={refreshingAll}
                onClick={handleRefreshAll}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
              >
                <RefreshIcon className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
                {refreshingAll ? "Refreshing..." : "Refresh All"}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-6xl">
          {error && (
            <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {[1, 2].map((k) => (
                <div key={k} className="h-72 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
              ))}
            </div>
          ) : widgets.length === 0 ? (
            <EmptyState
              icon={<ChartIcon className="h-5 w-5" />}
              title="No pinned dashboard widgets yet"
              description='Run a MongoDB read query in chat, switch to Table or Chart, and click "Pin Widget".'
              action={
                onBackToChats && (
                  <button
                    type="button"
                    onClick={onBackToChats}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                  >
                    Go to Chats
                  </button>
                )
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {widgets.map((w) => (
                <div key={w.widget_id}>
                  <DataBlockCard
                    block={{ ...(w.snapshot || {}), title: w.title, profile_id: w.profile_id, source: w.source }}
                    initialTab={w.default_tab}
                    initialChartType={w.chart_type}
                    initialXKey={w.x_key}
                    initialYKey={w.y_key}
                    pinnedMode
                    refreshing={refreshingId === w.widget_id}
                    onRefresh={() => handleRefreshOne(w.widget_id)}
                    onDelete={() => handleDelete(w.widget_id)}
                  />
                  <p className="px-1 text-[10px] text-slate-400 dark:text-slate-500">
                    Tool: <span className="font-mono">{w.tool_name || w.source}</span> · Last refreshed:{" "}
                    {w.last_refreshed_at ? new Date(w.last_refreshed_at).toLocaleString() : "—"}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
