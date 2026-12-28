import UsageTrace from "../models/usageTraceSchema.js";

export async function recordTrace(userId, threadId, route, trace) {
  if (!trace?.trace_id) return null;
  const now = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  return UsageTrace.create({
    traceId: trace.trace_id,
    userId,
    threadId,
    month,
    route: route || "chat",
    model: trace.model || "",
    totalDurationMs: Number(trace.total_duration_ms || 0),
    inputTokens: Number(trace.input_tokens || 0),
    outputTokens: Number(trace.output_tokens || 0),
    estimatedCostUsd: Number(trace.estimated_cost_usd || 0),
    failingNode: trace.failing_node || null,
    error: trace.error || null,
    ragScores: trace.rag_scores || [],
    spans: trace.spans || [],
  });
}

export async function listTraces(req, res) {
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
  const docs = await UsageTrace.find({ userId: req.userId }).sort({ createdAt: -1 }).limit(limit).lean();
  res.json({
    success: true,
    count: docs.length,
    traces: docs.map((d) => ({
      trace_id: d.traceId,
      thread_id: d.threadId,
      month: d.month,
      route: d.route,
      model: d.model,
      total_duration_ms: d.totalDurationMs,
      input_tokens: d.inputTokens,
      output_tokens: d.outputTokens,
      estimated_cost_usd: d.estimatedCostUsd,
      failing_node: d.failingNode,
      error: d.error,
      rag_scores: d.ragScores || [],
      spans: d.spans || [],
      created_at: d.createdAt,
    })),
  });
}

export async function getMonthlyRollup(req, res) {
  const rows = await UsageTrace.aggregate([
    { $match: { userId: req.userId } },
    {
      $group: {
        _id: "$month",
        turns: { $sum: 1 },
        input_tokens: { $sum: "$inputTokens" },
        output_tokens: { $sum: "$outputTokens" },
        estimated_cost_usd: { $sum: "$estimatedCostUsd" },
        avg_duration_ms: { $avg: "$totalDurationMs" },
        errors: { $sum: { $cond: [{ $ifNull: ["$failingNode", false] }, 1, 0] } },
      },
    },
    { $sort: { _id: 1 } },
    { $limit: 12 },
  ]);
  res.json({
    success: true,
    months: rows.map((r) => ({
      month: r._id,
      turns: r.turns,
      input_tokens: r.input_tokens,
      output_tokens: r.output_tokens,
      estimated_cost_usd: Number((r.estimated_cost_usd || 0).toFixed(6)),
      avg_duration_ms: Math.round(r.avg_duration_ms || 0),
      errors: r.errors,
    })),
  });
}
