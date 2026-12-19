import { describe, expect, it } from "vitest";
import {
  computeCommandCenter,
  type CcCall,
  type CcLead,
  type CcReport,
} from "@/lib/command-center";
import {
  DASHBOARD_METRICS_KEYS,
  computeDeskToday,
  dashboardMetricsBody,
  type DeskRecordingRow,
} from "@/lib/dashboard-metrics";

/**
 * HQ ↔ Android desk counter parity: given the same rows, computeDeskToday
 * (GET /api/public/agent/dashboard-metrics) must agree with the HQ Sales
 * Command Center on assigned / called / connected for the same agent+day.
 * This is the P0 "HQ ও My Desk কাউন্টারে অমিল" regression guard.
 */

const NOW = new Date("2026-12-19T04:00:00Z"); // 10:00 Dhaka → day 2026-12-19
const TODAY = "2026-12-19";
const AGENT = "a1";
const OTHER = "a2";

const lead = (id: string, o: Partial<CcLead> = {}): CcLead => ({
  id,
  status: "contacted",
  temperature: null,
  outcome_category: null,
  source: "facebook",
  created_at: "2026-12-10T06:00:00Z",
  assigned_agent_id: null,
  assigned_to: null,
  ...o,
});

const report = (id: string, o: Partial<CcReport> = {}): CcReport => ({
  id,
  lead_id: "L1",
  agent_id: AGENT,
  category: null,
  customer_response: null,
  next_action: null,
  requirement: null,
  submitted_at: "2026-12-19T03:00:00Z",
  created_at: "2026-12-19T03:00:00Z",
  connected: false,
  recording_id: null,
  status: "submitted",
  ...o,
});

const recording = (id: string, o: Partial<DeskRecordingRow & CcCall> = {}): DeskRecordingRow & CcCall => ({
  id,
  lead_id: "L1",
  agent_id: AGENT,
  created_at: "2026-12-19T01:00:00Z",
  duration_seconds: 45,
  ...o,
});

// --- shared scenario -------------------------------------------------------
// L4's owner columns diverge (assigned_to=a1, assigned_agent_id=a2): the OR
// fetch returns it for both agents; ownerOf must attribute it to a2 only.
const LEADS: CcLead[] = [
  lead("L1", { assigned_to: AGENT, assigned_agent_id: AGENT, status: "follow_up" }),
  lead("L2", { assigned_agent_id: AGENT, status: "pending" }), // legacy single-column owner
  lead("L3", { assigned_to: OTHER, assigned_agent_id: OTHER }),
  lead("L4", { assigned_to: AGENT, assigned_agent_id: OTHER, created_at: "2026-12-13T06:00:00Z" }), // conflict
  lead("L5"), // unassigned pool
  lead("L6", { assigned_to: AGENT, assigned_agent_id: AGENT, status: "pending", created_at: "2026-12-19T02:00:00Z" }),
];

// R1 submitted yesterday → not today. R2 created yesterday but submitted today
// → today (reportDay rule). R3 still pending → never counts. R4 is the other
// agent's report. C3 is already claimed by R2.
const REPORTS: CcReport[] = [
  report("R1", { submitted_at: "2026-12-18T15:00:00Z", created_at: "2026-12-18T14:00:00Z", connected: true, category: "site_visit" }),
  report("R2", { created_at: "2026-12-18T20:00:00Z", connected: true, category: "interested", recording_id: "C3" }),
  report("R3", { status: "pending", submitted_at: null, created_at: "2026-12-19T02:30:00Z", connected: null }),
  report("R4", { agent_id: OTHER, submitted_at: "2026-12-19T03:30:00Z", created_at: "2026-12-19T03:30:00Z", connected: true, category: "site_visit" }),
];

const RECORDINGS: (DeskRecordingRow & CcCall)[] = [
  recording("C1"), // 45s → connected
  recording("C2", { created_at: "2026-12-19T02:00:00Z", duration_seconds: 5 }), // not connected
  recording("C3", { created_at: "2026-12-19T00:30:00Z", duration_seconds: 300 }), // claimed by R2
  recording("C4", { created_at: "2026-12-18T10:00:00Z", duration_seconds: 100 }), // yesterday
  recording("C5", { agent_id: OTHER, duration_seconds: 50 }), // other agent
];

const desk = (agentId: string) =>
  computeDeskToday({ agentId, leads: LEADS, reports: REPORTS, recordings: RECORDINGS, now: NOW });

const hq = (agentId: string) =>
  computeCommandCenter({
    leads: LEADS,
    // The HQ feed only ever delivers submitted reports; pending arrives in the
    // separate pendingReports channel (audit only, never a call count).
    reports: REPORTS.filter((r) => r.status === "submitted"),
    pendingReports: REPORTS.filter((r) => r.status !== "submitted"),
    calls: RECORDINGS,
    followUps: [],
    agents: [{ id: AGENT, name: "Agent 1" }, { id: OTHER, name: "Agent 2" }],
    filters: { fromDay: TODAY, toDay: TODAY, agentId, source: null, project: null },
    now: NOW,
    dailyLeadQuota: 50,
  });

describe("dashboard-metrics ↔ command-center parity", () => {
  it("assigned / called / connected match the HQ board for the same agent and Dhaka day", () => {
    const d = desk(AGENT);
    const cc = hq(AGENT);

    // assigned: L1, L2, L6 — conflict (L4), foreign (L3) and pool (L5) excluded.
    expect(d.assigned).toBe(3);
    // called: R2 (submitted today despite yesterday's created_at) + C1 + C2.
    // R1 (yesterday), R3 (pending), R4 (other agent), C3 (claimed), C4 (yesterday),
    // C5 (other agent) are all out.
    expect(d.called).toBe(3);
    // connected: R2.connected + C1 (45s > 10s); C2's 5s is below the threshold.
    expect(d.connected).toBe(2);

    expect(d.assigned).toBe(cc.kpi.totalLeads);
    expect(d.called).toBe(cc.kpi.callsToday);
    expect(d.connected).toBe(cc.kpi.connectedToday);
  });

  it("the second agent's counters also agree with HQ", () => {
    const d = desk(OTHER);
    const cc = hq(OTHER);
    expect(d.assigned).toBe(cc.kpi.totalLeads);
    expect(d.called).toBe(cc.kpi.callsToday);
    expect(d.connected).toBe(cc.kpi.connectedToday);
    // L3 plus L4: the route's OR fetch returns L4 for a1 as well, but the
    // ownerOf filter attributes it to exactly one desk (assigned_agent_id wins,
    // the same attribution as the HQ board).
    expect(d.assigned).toBe(2);
    expect(d.called).toBe(2); // R4 + C5 (other agent's own rows)
    expect(d.connected).toBe(2);
  });

  it("a row the OR fetch returns for both agents counts for exactly one desk", () => {
    // L4: assigned_to=a1, assigned_agent_id=a2 (divergent columns — impossible
    // after trigger 0023 syncs them, but the filter must stay honest for any
    // legacy row). Never double-counted, never dropped from both.
    expect(desk(AGENT).assigned).toBe(3); // L1, L2, L6 — not L4
    expect(desk(OTHER).assigned).toBe(2); // L3, L4
    expect(hq(AGENT).kpi.totalLeads).toBe(3);
    expect(hq(OTHER).kpi.totalLeads).toBe(2);
  });

  it("a pending report never becomes a call", () => {
    const d = computeDeskToday({
      agentId: AGENT,
      leads: [],
      reports: [report("P1", { status: "pending", submitted_at: null, created_at: "2026-12-19T02:30:00Z", connected: true })],
      recordings: [],
      now: NOW,
    });
    expect(d.called).toBe(0);
    expect(d.connected).toBe(0);
  });

  it("connected uses the strict > CONNECTED_SECONDS rule for unreported recordings", () => {
    const at = (duration_seconds: number) =>
      computeDeskToday({
        agentId: AGENT,
        leads: [],
        reports: [],
        recordings: [recording("X", { duration_seconds })],
        now: NOW,
      }).connected;
    expect(at(10)).toBe(0); // exactly 10s is not connected (same as HQ)
    expect(at(11)).toBe(1);
  });

  it("a recording already claimed by a submitted report is not double-counted", () => {
    const d = computeDeskToday({
      agentId: AGENT,
      leads: [],
      reports: [report("R", { recording_id: "C1", connected: false })],
      recordings: [recording("C1", { duration_seconds: 300 })],
      now: NOW,
    });
    expect(d.called).toBe(1); // the report, not the recording
    expect(d.connected).toBe(0); // report says not connected; the 300s recording stays hidden
  });
});

describe("dashboard-metrics response contract", () => {
  it("keeps the exact JSON keys the Android DeskModels.kt parser expects", () => {
    const body = dashboardMetricsBody(desk(AGENT));
    expect(Object.keys(body)).toEqual([...DASHBOARD_METRICS_KEYS]);
    expect(Object.keys(body)).toEqual([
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
    ]);
    expect(body.date_key).toBe(TODAY);
    expect(body.time_zone).toBe("Asia/Dhaka");
  });

  it("computes priority buckets and progress from the same canonical rows", () => {
    const d = desk(AGENT);
    // hot = owned pending (L2, L6); follow-ups due = owned follow_up (L1);
    // new today = owned created today (L6); progress = 3/3 called.
    expect(d.hotLeads).toBe(2);
    expect(d.followUpsDue).toBe(1);
    expect(d.newAssigned).toBe(1);
    // Category buckets come from today's submitted reports only (R2 → interested).
    expect(d.interested).toBe(1);
    expect(d.siteVisit).toBe(0);
    expect(d.missedRetry).toBe(0);
    expect(d.progressPercent).toBe(100);
  });
});
