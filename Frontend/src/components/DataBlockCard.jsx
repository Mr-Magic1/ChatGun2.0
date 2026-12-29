import { flexRender } from "@tanstack/react-table";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CheckIcon, CopyIcon, DownloadIcon, PinIcon, RefreshIcon, TrashIcon } from "./Icons.jsx";

const PIE_COLORS = ["#0f172a", "#0284c7", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#14b8a6", "#ec4899"];

function suggestChartType(columns, numericCols, rows, xKey) {
  if (!numericCols.length || !rows.length) return "bar";
  if (/(date|time|month|day|year|week|created|updated)/i.test(xKey || "")) return "line";
  if (rows.length <= 8 && numericCols.length === 1 && columns.length >= 2) return "pie";
  return "bar";
}

function escapeCsvCell(v) {
  const s = String(v ?? "").replace(/\r?\n/g, " ");
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function DataBlockCard({
  block,
  initialTab = "table",
  initialChartType = "",
  initialXKey = "",
  initialYKey = "",
  onPin,
  onConvertToDoc,
  onRefresh,
  onDelete,
  refreshing = false,
  pinnedMode = false,
}) {
  const rows = useMemo(() => (Array.isArray(block?.rows) ? block.rows : []), [block]);
  const columns = useMemo(
    () => (Array.isArray(block?.columns) && block.columns.length ? block.columns : rows[0] ? Object.keys(rows[0]) : []),
    [block, rows]
  );
  const numericCols = useMemo(() => {
    if (Array.isArray(block?.numeric_columns) && block.numeric_columns.length) {
      return block.numeric_columns;
    }
    return columns.filter((col) =>
      rows.slice(0, 30).some((r) => typeof r?.[col] === "number" && Number.isFinite(r[col]))
    );
  }, [block, columns, rows]);

  const defaultX = initialXKey && columns.includes(initialXKey)
    ? initialXKey
    : columns.find((c) => !numericCols.includes(c)) || columns[0] || "";
  const defaultY = initialYKey && numericCols.includes(initialYKey)
    ? initialYKey
    : numericCols[0] || "";

  const [tab, setTab] = useState(
    initialTab === "chart" && numericCols.length ? "chart" : "table"
  );
  const [xKey, setXKey] = useState(defaultX);
  const [yKey, setYKey] = useState(defaultY);
  const [chartType, setChartType] = useState(
    initialChartType || suggestChartType(columns, numericCols, rows, defaultX)
  );
  const [sorting, setSorting] = useState([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [copiedCol, setCopiedCol] = useState("");
  const [copiedJson, setCopiedJson] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const chartWrapRef = useRef(null);

  const tableCols = useMemo(
    () =>
      columns.map((col) => ({
        accessorKey: col,
        header: col,
        cell: (info) => {
          const val = info.getValue();
          if (val === null || val === undefined) return <span className="text-slate-400">null</span>;
          return <span className="block max-w-[260px] truncate" title={String(val)}>{String(val)}</span>;
        },
      })),
    [columns]
  );

  const table = useLegacyTable({
    data: rows,
    columns: tableCols,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 10 } },
  });

  const chartData = useMemo(() => {
    if (!xKey || !yKey) return [];
    return rows.slice(0, 50).map((r) => ({
      name: String(r[xKey] ?? "").slice(0, 28),
      value: Number(r[yKey]) || 0,
    }));
  }, [rows, xKey, yKey]);

  const handleCopyColumn = async (col) => {
    try {
      const text = rows.map((r) => String(r[col] ?? "")).join("\n");
      await navigator.clipboard.writeText(text);
      setCopiedCol(col);
      window.setTimeout(() => setCopiedCol(""), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const handleExportCsv = () => {
    const header = columns.map(escapeCsvCell).join(",");
    const body = rows.map((r) => columns.map((c) => escapeCsvCell(r[c])).join(",")).join("\n");
    downloadBlob(
      new Blob([`${header}\n${body}`], { type: "text/csv;charset=utf-8;" }),
      `${(block?.title || "data").replace(/[^a-z0-9_-]+/gi, "_")}.csv`
    );
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(rows, null, 2));
      setCopiedJson(true);
      window.setTimeout(() => setCopiedJson(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const handleDownloadPng = () => {
    const svg = chartWrapRef.current?.querySelector("svg.recharts-surface");
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const width = Math.max(400, Math.round(rect.width || 640));
    const height = Math.max(240, Math.round(rect.height || 320));
    const serialized = new XMLSerializer().serializeToString(svg);
    const svgBlob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width * 2;
      canvas.height = height * 2;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(2, 2);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob((blob) => {
        if (blob) downloadBlob(blob, `${(block?.title || "chart").replace(/[^a-z0-9_-]+/gi, "_")}.png`);
        URL.revokeObjectURL(url);
      }, "image/png");
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  };

  const handlePin = async () => {
    if (!onPin || pinBusy) return;
    setPinBusy(true);
    try {
      await onPin({
        title: block.title || block.tool_name || "Data Widget",
        source: block.source || "mongodb",
        default_tab: tab === "chart" ? "chart" : "table",
        chart_type: chartType,
        x_key: xKey,
        y_key: yKey,
        profile_id: block.profile_id || "local",
        tool_name: block.tool_name || "",
        query_args: block.arguments || {},
        sql: block.sql || block.arguments?.sql || "",
        file_ids: block.file_ids || block.arguments?.file_ids || [],
        snapshot: block,
      });
    } finally {
      setPinBusy(false);
    }
  };

  if (!columns.length) return null;

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs dark:border-slate-700 dark:bg-slate-900">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/80 px-3 py-2 dark:border-slate-800 dark:bg-slate-800/60">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
            {block.title || "Query Result"}
          </span>
          <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
            {rows.length} row{rows.length === 1 ? "" : "s"}
            {block.truncated ? "+" : ""}
          </span>
          <span className="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
            {block.profile_id || block.source || "data"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {["table", "chart", "json"].map((id) => (
            <button
              key={id}
              type="button"
              disabled={id === "chart" && !numericCols.length}
              onClick={() => setTab(id)}
              title={id === "chart" && !numericCols.length ? "No numeric column available for charting" : undefined}
              className={`rounded-md px-2 py-1 text-[11px] font-semibold capitalize transition disabled:opacity-40 cursor-pointer ${
                tab === id
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                  : "text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
              }`}
            >
              {id === "json" ? "Raw JSON" : id}
            </button>
          ))}
        </div>
      </div>

      {/* Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-1.5 text-[11px] dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
          >
            <DownloadIcon className="h-3 w-3" />
            CSV
          </button>
          {tab === "chart" && (
            <button
              type="button"
              onClick={handleDownloadPng}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
            >
              <DownloadIcon className="h-3 w-3" />
              PNG
            </button>
          )}
          {onConvertToDoc && (
            <>
              <button
                type="button"
                onClick={() => onConvertToDoc(block, "pdf")}
                className="rounded-md border border-slate-200 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
              >
                → PDF
              </button>
              <button
                type="button"
                onClick={() => onConvertToDoc(block, "pptx")}
                className="rounded-md border border-slate-200 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
              >
                → PPTX
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!pinnedMode && onPin && (
            <button
              type="button"
              disabled={pinBusy}
              onClick={handlePin}
              className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 cursor-pointer"
            >
              <PinIcon className="h-3 w-3" />
              {pinBusy ? "Pinning..." : "Pin Widget"}
            </button>
          )}
          {onRefresh && (
            <button
              type="button"
              disabled={refreshing}
              onClick={onRefresh}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshIcon className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              title="Unpin widget"
              className="rounded-md border border-rose-200 p-1 text-rose-600 hover:bg-rose-50 dark:border-rose-500/40 dark:text-rose-400 dark:hover:bg-rose-500/15 cursor-pointer"
            >
              <TrashIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {tab === "table" && (
        <div className="p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={globalFilter ?? ""}
              onChange={(e) => setGlobalFilter(e.target.value)}
              placeholder="Search rows..."
              className="w-full max-w-xs rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs focus:border-slate-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {table.getFilteredRowModel().rows.length} matching
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-max border-collapse text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    {hg.headers.map((header) => {
                      const colId = header.column.id;
                      const sortState = header.column.getIsSorted();
                      return (
                        <th
                          key={header.id}
                          className="border-b border-slate-200 px-3 py-2 font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                        >
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={header.column.getToggleSortingHandler()}
                              className="inline-flex items-center gap-1 hover:text-slate-950 dark:hover:text-white cursor-pointer"
                            >
                              <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                              {sortState === "asc" && <span>↑</span>}
                              {sortState === "desc" && <span>↓</span>}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyColumn(colId)}
                              title={`Copy column ${colId}`}
                              className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 cursor-pointer"
                            >
                              {copiedCol === colId ? (
                                <CheckIcon className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <CopyIcon className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="px-3 py-1.5 text-slate-700 dark:text-slate-300">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <select
              value={table.getState().pagination.pageSize}
              onChange={(e) => table.setPageSize(Number(e.target.value))}
              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 dark:border-slate-700 dark:bg-slate-800"
            >
              {[10, 25, 50].map((sz) => (
                <option key={sz} value={sz}>
                  {sz} / page
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!table.getCanPreviousPage()}
                onClick={() => table.previousPage()}
                className="rounded border border-slate-200 px-2 py-0.5 disabled:opacity-40 dark:border-slate-700 cursor-pointer"
              >
                Prev
              </button>
              <span>
                Page {table.getState().pagination.pageIndex + 1} / {Math.max(1, table.getPageCount())}
              </span>
              <button
                type="button"
                disabled={!table.getCanNextPage()}
                onClick={() => table.nextPage()}
                className="rounded border border-slate-200 px-2 py-0.5 disabled:opacity-40 dark:border-slate-700 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === "chart" && (
        <div className="p-3">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <select
              value={chartType}
              onChange={(e) => setChartType(e.target.value)}
              aria-label="Chart type"
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="bar">Bar</option>
              <option value="line">Line</option>
              <option value="area">Area</option>
              <option value="pie">Pie</option>
            </select>
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-500">
              X:
              <select
                value={xKey}
                onChange={(e) => setXKey(e.target.value)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {columns.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-500">
              Y:
              <select
                value={yKey}
                onChange={(e) => setYKey(e.target.value)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {numericCols.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
          </div>

          <div ref={chartWrapRef} className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              {chartType === "line" ? (
                <LineChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="value" name={yKey} stroke="#0284c7" strokeWidth={2} />
                </LineChart>
              ) : chartType === "area" ? (
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Area type="monotone" dataKey="value" name={yKey} stroke="#0284c7" fill="#0284c7" fillOpacity={0.2} />
                </AreaChart>
              ) : chartType === "pie" ? (
                <PieChart>
                  <Tooltip />
                  <Legend />
                  <Pie data={chartData} dataKey="value" nameKey="name" outerRadius={85} label>
                    {chartData.map((entry, idx) => (
                      <Cell key={`${entry.name}-${idx}`} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                </PieChart>
              ) : (
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="value" name={yKey} fill="#0284c7" radius={[4, 4, 0, 0]} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {tab === "json" && (
        <div className="p-3">
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              onClick={handleCopyJson}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800 cursor-pointer"
            >
              {copiedJson ? <CheckIcon className="h-3 w-3 text-emerald-600" /> : <CopyIcon className="h-3 w-3" />}
              {copiedJson ? "Copied!" : "Copy JSON"}
            </button>
          </div>
          <pre className="max-h-72 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-slate-100 dark:border-slate-800">
            {JSON.stringify(rows, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
