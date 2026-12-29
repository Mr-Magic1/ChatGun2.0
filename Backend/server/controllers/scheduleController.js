import * as schedules from "../services/scheduleService.js";

export async function listSchedules(req, res) {
  const items = await schedules.listSchedules(req.userId);
  res.json({ success: true, count: items.length, schedules: items });
}

export async function createSchedule(req, res) {
  const schedule = await schedules.createSchedule(req.userId, req.body || {});
  res.status(201).json({ success: true, schedule });
}

export async function updateSchedule(req, res) {
  const schedule = await schedules.updateSchedule(
    req.userId,
    req.params.scheduleId,
    req.body || {}
  );
  res.json({ success: true, schedule });
}

export async function deleteSchedule(req, res) {
  const result = await schedules.deleteSchedule(req.userId, req.params.scheduleId);
  res.json({ success: true, ...result });
}

export async function runNow(req, res) {
  const schedule = await schedules.runScheduleNow(req.userId, req.params.scheduleId);
  res.json({ success: true, schedule });
}
