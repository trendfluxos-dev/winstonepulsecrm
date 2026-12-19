/**
 * Android desk KPIs — the ONE definition of "today's desk numbers" behind
 * GET /api/public/agent/dashboard-metrics. Pure over rows the route already
 * fetched, so HQ↔desk parity is unit-testable without a database.
 *
 * Parity contract with computeCommandCenter (filters = today + this agent):
 * - assigned   = kpi.totalLeads     owner via kpi-contract ownerOf — the same
 *                                   rule the HQ board and My Desk count with
 * - called     = kpi.callsToday      submitted reports by report day (submitted_at
 *                                   ?? created_at, Asia/Dhaka) plus synced phone
 *                                   recordings that no submitted report claims yet
 * - connected  = kpi.connectedToday  report.connected, or duration > CONNECTED_SECONDS
 *                                   for unreported recordings
 * Category buckets and priority tiles derive from those same row sets, so no
 * counter can drift on its own. Response keys are frozen by
 * DASHBOARD_METRICS_KEYS — the Android DeskModels.kt JSON contract.
 */
import { CONNECTED_SECONDS } from "@/lib/command-center";
import { dhakaDay } from "@/lib/lead-groups";
import { ownerOf } from "@/lib/kpi-contract";

export type DeskLeadRow = {
  id: string;
  status: string;
  created_at: string | null;
  assigned_to?: string | null;
  assigned_agent_id?: string | null;
};

export type DeskReportRow = {
  id: string;
  agent_id: string | null;
  lead_id?: string | null;
  status?: string | null;
  category?: string | null;
  connected?: boolean | null;
  recording_id?: string | null;
  created_at: string;
  submitted_at?: string | null;
};

export type DeskRecordingRow = {
  id: string;
  agent_id: string | null;
  created_at: string;
  duration_seconds?: number | null;
};

export type DeskTodayInput = {
  agentId: string;
  leads: DeskLeadRow[];
  /** Submitted rows only (the route filters status; the fn re-checks as defence in depth). */
  reports: DeskReportRow[];
  recordings: DeskRecordingRow[];
  now: Date;
};

export type DeskTodayMetrics = {
  dateKey: string;
  progressPercent: number;
  assigned: number;
  called: number;
  connected: number;
  interested: number;
  followUp: number;
  siteVisit: number;
  hotLeads: number;
  followUpsDue: number;
  newAssigned: number;
  missedRetry: number;
};

export function computeDeskToday(input: DeskTodayInput): DeskTodayMetrics {
  const { agentId, now } = input;
  const dateKey = dhakaDay(now);

  // Canonical metrics owner (kpi-contract ownerOf): the route's OR fetch
  // returns a row for BOTH agents when the owner columns disagree — this
  // filter keeps it in exactly one desk, the same attribution the HQ board uses.
  const owned = input.leads.filter((l) => ownerOf(l) === agentId);

  // Same reportDay rule as the HQ board: submitted_at when present, else created_at.
  const todaysReports = input.reports.filter(
    (r) =>
      r.agent_id === agentId &&
      (r.status ?? "submitted") === "submitted" &&
      dhakaDay(r.submitted_at ?? r.created_at) === dateKey,
  );

  // A recording already claimed by a submitted report is not a second call.
  const reportedRecordings = new Set(
    input.reports.map((r) => r.recording_id).filter((id): id is string => Boolean(id)),
  );
  const todaysRecordings = input.recordings.filter(
    (c) => c.agent_id === agentId && dhakaDay(c.created_at) === dateKey && !reportedRecordings.has(c.id),
  );

  const called = todaysReports.length + todaysRecordings.length;
  const connected =
    todaysReports.filter((r) => Boolean(r.connected)).length +
    todaysRecordings.filter((c) => (c.duration_seconds ?? 0) > CONNECTED_SECONDS).length;

  const interested = todaysReports.filter((r) => r.category === "interested" || r.category === "hot_lead").length;
  const followUp = todaysReports.filter((r) => r.category === "follow_up").length;
  const siteVisit = todaysReports.filter((r) => r.category === "site_visit").length;
  const missedRetry = todaysReports.filter((r) => r.category === "no_answer" || r.category === "callback").length;

  const hotLeads = owned.filter((l) => l.status === "pending").length;
  const followUpsDue = owned.filter((l) => l.status === "follow_up").length;
  const newAssigned = owned.filter((l) => l.created_at && dhakaDay(l.created_at) === dateKey).length;

  const progressPercent = owned.length > 0 ? Math.min(100, Math.round((called / owned.length) * 100)) : 0;

  return {
    dateKey,
    progressPercent,
    assigned: owned.length,
    called,
    connected,
    interested,
    followUp,
    siteVisit,
    hotLeads,
    followUpsDue,
    newAssigned,
    missedRetry,
  };
}

/** Frozen JSON contract — consumed by DeskModels.kt (dashboardMetrics). */
export const DASHBOARD_METRICS_KEYS = [
  "ok",
  "date_key",
  "time_zone",
  "progress_percent",
  "assigned",
  "called",
  "connected",
  "interested",
  "follow_up",
  "site_visit",
  "hot_leads",
  "follow_ups_due",
  "new_assigned",
  "missed_retry",
] as const;

export function dashboardMetricsBody(m: DeskTodayMetrics): Record<string, unknown> {
  return {
    ok: true,
    date_key: m.dateKey,
    time_zone: "Asia/Dhaka",
    progress_percent: m.progressPercent,
    assigned: m.assigned,
    called: m.called,
    connected: m.connected,
    interested: m.interested,
    follow_up: m.followUp,
    site_visit: m.siteVisit,
    hot_leads: m.hotLeads,
    follow_ups_due: m.followUpsDue,
    new_assigned: m.newAssigned,
    missed_retry: m.missedRetry,
  };
}
