import mongoose from "mongoose";

const dashboardWidgetSchema = new mongoose.Schema(
  {
    widgetId: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    source: { type: String, enum: ["mongodb", "duckdb"], default: "mongodb" },
    defaultTab: { type: String, enum: ["table", "chart"], default: "chart" },
    chartType: { type: String, enum: ["bar", "line", "area", "pie"], default: "bar" },
    xKey: { type: String, default: "" },
    yKey: { type: String, default: "" },
    profileId: { type: String, default: "local" },
    toolName: { type: String, default: "" },
    queryArgs: { type: mongoose.Schema.Types.Mixed, default: {} },
    fileIds: { type: [String], default: [] },
    sql: { type: String, default: "" },
    snapshot: { type: mongoose.Schema.Types.Mixed, default: {} },
    lastRefreshedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

dashboardWidgetSchema.index({ userId: 1, createdAt: -1 });

export default mongoose.model("DashboardWidget", dashboardWidgetSchema);
