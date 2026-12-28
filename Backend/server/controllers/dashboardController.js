import * as dashboards from "../services/dashboardService.js";

export async function list(req, res) {
  const widgets = await dashboards.listWidgets(req.userId);
  res.json({ success: true, count: widgets.length, widgets });
}

export async function create(req, res) {
  const widget = await dashboards.pinWidget(req.userId, req.body || {});
  res.status(201).json({ success: true, widget });
}

export async function remove(req, res) {
  const result = await dashboards.deleteWidget(req.userId, req.params.widgetId);
  res.json({ success: true, ...result });
}

export async function refresh(req, res) {
  const widget = await dashboards.refreshWidget(req.userId, req.params.widgetId);
  res.json({ success: true, widget });
}
