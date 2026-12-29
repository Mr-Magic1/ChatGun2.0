import crypto from "crypto";
import DashboardWidget from "../models/dashboardWidgetSchema.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";
import { resolveProfileForInternal } from "./dbProfileService.js";
import { queryRagTables } from "./fileService.js";

const READ_ONLY_DB_TOOLS = new Set([
  "find_documents",
  "aggregate_read_only",
  "count_documents",
  "distinct_values",
  "list_collections",
  "list_databases",
  "query_sql_read_only",
  "query_data_file",
  "list_sql_tables",
]);

export function formatWidget(doc) {
  return {
    widget_id: doc.widgetId,
    title: doc.title,
    source: doc.source,
    default_tab: doc.defaultTab,
    chart_type: doc.chartType,
    x_key: doc.xKey || "",
    y_key: doc.yKey || "",
    profile_id: doc.profileId || "local",
    tool_name: doc.toolName || "",
    query_args: doc.queryArgs || {},
    file_ids: doc.fileIds || [],
    sql: doc.sql || "",
    snapshot: doc.snapshot || {},
    last_refreshed_at: doc.lastRefreshedAt || doc.updatedAt,
    created_at: doc.createdAt,
  };
}

export async function listWidgets(userId) {
  const docs = await DashboardWidget.find({ userId }).sort({ createdAt: -1 }).limit(50);
  return docs.map(formatWidget);
}

export async function pinWidget(userId, input = {}) {
  const rawSource = String(input.source || "").toLowerCase();
  const toolName = String(input.tool_name || "").trim();
  const isSqlTool = toolName === "query_sql_read_only" || toolName === "query_data_file" || toolName === "list_sql_tables";
  const source = rawSource === "duckdb" || rawSource === "sql" || isSqlTool ? "duckdb" : "mongodb";
  if (toolName && !READ_ONLY_DB_TOOLS.has(toolName)) {
    throw new HttpError(400, "Only read-only queries can be pinned to Dashboards.");
  }
  const title = String(input.title || toolName || "Pinned Query").trim().slice(0, 120);
  const snapshot = input.snapshot || {};
  const rows = Array.isArray(snapshot.rows) ? snapshot.rows.slice(0, 200) : [];
  const queryArgs = input.query_args && typeof input.query_args === "object" ? input.query_args : {};
  const derivedSql = String(input.sql || queryArgs.sql || "");
  const derivedFileIds = Array.isArray(input.file_ids)
    ? input.file_ids
    : Array.isArray(queryArgs.file_ids)
      ? queryArgs.file_ids
      : [];

  const doc = await DashboardWidget.create({
    widgetId: crypto.randomUUID().replace(/-/g, ""),
    userId,
    title,
    source,
    defaultTab: input.default_tab === "table" ? "table" : "chart",
    chartType: ["bar", "line", "area", "pie"].includes(input.chart_type) ? input.chart_type : "bar",
    xKey: String(input.x_key || ""),
    yKey: String(input.y_key || ""),
    profileId: String(input.profile_id || "local").trim().toLowerCase() || "local",
    toolName,
    queryArgs,
    fileIds: derivedFileIds,
    sql: derivedSql,
    snapshot: { ...snapshot, rows },
    lastRefreshedAt: new Date(),
  });
  return formatWidget(doc);
}

export async function deleteWidget(userId, widgetId) {
  const deleted = await DashboardWidget.findOneAndDelete({ userId, widgetId });
  if (!deleted) throw new HttpError(404, "Widget not found.");
  return { deleted: true, widget_id: widgetId };
}

export async function refreshWidget(userId, widgetId) {
  const doc = await DashboardWidget.findOne({ userId, widgetId });
  if (!doc) throw new HttpError(404, "Widget not found.");

  let nextSnapshot = null;
  if (doc.source === "duckdb" && doc.fileIds?.length && doc.sql) {
    const res = await queryRagTables(userId, {
      file_ids: doc.fileIds,
      sql: doc.sql,
      limit: 200,
    });
    const rows = res.rows || [];
    const cols = res.columns || [];
    const numCols = cols.filter((c) =>
      rows.slice(0, 50).some((r) => typeof r[c] === "number")
    );
    nextSnapshot = {
      id: doc.widgetId,
      source: "duckdb",
      title: doc.title,
      columns: cols,
      numeric_columns: numCols,
      rows,
      total_rows: rows.length,
      truncated: Boolean(res.truncated),
    };
  } else if (doc.source === "duckdb" && !READ_ONLY_DB_TOOLS.has(doc.toolName)) {
    throw new HttpError(400, "Widget has no saved DuckDB SQL query to refresh.");
  } else {
    if (!READ_ONLY_DB_TOOLS.has(doc.toolName)) {
      throw new HttpError(400, "Widget query is not an allowed read-only tool.");
    }
    const isSqlTool = doc.toolName === "query_sql_read_only" || doc.toolName === "query_data_file" || doc.toolName === "list_sql_tables";
    const dbProfile = isSqlTool ? null : await resolveProfileForInternal(userId, doc.profileId || "local");
    try {
      const { data } = await ai.post("/db/query/rerun", {
        tool_name: doc.toolName,
        arguments: doc.queryArgs || {},
        profile_id: doc.profileId || "local",
        db_profile: dbProfile,
      });
      nextSnapshot = data.data_block;
    } catch (err) {
      if (err.response?.status === 400 || err.response?.status === 422) {
        throw new HttpError(err.response.status, err.response.data.detail || "Refresh failed.");
      }
      throw new HttpError(502, `Could not refresh widget: ${err.message}`);
    }
  }

  doc.snapshot = nextSnapshot;
  doc.lastRefreshedAt = new Date();
  await doc.save();
  return formatWidget(doc);
}
