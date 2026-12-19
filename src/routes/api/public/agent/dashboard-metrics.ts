import { createFileRoute } from "@tanstack/react-router";

/**
 * Agent dashboard KPIs for the Android V2 home screen.
 *
 * GET /api/public/agent/dashboard-metrics
 * Header: x-device-token
 *
 * Returns today's progress counts: assigned, called, connected, interested,
 * follow-up, site-visit, plus priority buckets. All arithmetic lives in
 * @/lib/dashboard-metrics (pure) so the numbers are pinned to the same
 * definitions as the HQ Sales Command Center:
 * - owner counting uses kpi-contract ownerOf (identical to the HQ board's
 *   lead attribution — a row can never count for two desks at once);
 * - "called" = submitted reports by Dhaka report day + synced recordings no
 *   submitted report claims yet — never pending, never double-counted;
 * - "connected" = report.connected, or duration > CONNECTED_SECONDS for
 *   unreported recordings (identical to kpi.connectedToday).
 */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export const Route = createFileRoute("/api/public/agent/dashboard-metrics")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { resolveApiCaller } = await import("@/lib/device-auth.server");
        const caller = await resolveApiCaller(request);
        if (caller.kind !== "device") return json({ error: "Unauthorized" }, 401);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { computeDeskToday, dashboardMetricsBody } = await import("@/lib/dashboard-metrics");
        const { dhakaDay } = await import("@/lib/lead-groups");
        const agentId = caller.profile.id;

        // "Today" is the Bangladesh business day, not the UTC day: UTC midnight
        // is 6:00 AM in Dhaka, which would park early-morning calls in yesterday.
        const now = new Date();
        const dateKey = dhakaDay(now);
        const todayIso = new Date(`${dateKey}T00:00:00+06:00`).toISOString();

        const [{ data: leads, error: leadsError }, { data: reports, error: reportsError }, { data: recordings, error: recordingsError }] =
          await Promise.all([
            supabaseAdmin
              .from("leads")
              .select("id, status, created_at, assigned_to, assigned_agent_id")
              // Candidate fetch only — computeDeskToday re-filters through
              // ownerOf so a divergent row counts for exactly one agent.
              .or(`assigned_to.eq.${agentId},assigned_agent_id.eq.${agentId}`),
            supabaseAdmin
              .from("call_reports")
              .select("id, agent_id, lead_id, status, category, connected, recording_id, created_at, submitted_at")
              .eq("agent_id", agentId)
              .eq("status", "submitted")
              // Report day = submitted_at (fallback created_at) must land today:
              // submitted today regardless of creation, or still unsubmitted today.
              .or(`submitted_at.gte.${todayIso},and(submitted_at.is.null,created_at.gte.${todayIso})`),
            supabaseAdmin
              .from("call_recordings")
              .select("id, agent_id, created_at, duration_seconds")
              .eq("agent_id", agentId)
              .gte("created_at", todayIso),
          ]);

        // A failed read must not show silently wrong numbers: 500 keeps the
        // app on its offline fallback tiles instead of a fake zero-progress day.
        if (leadsError || reportsError || recordingsError) {
          return json({ error: "Dashboard metrics unavailable" }, 500);
        }

        const metrics = computeDeskToday({
          agentId,
          leads: leads ?? [],
          reports: reports ?? [],
          recordings: recordings ?? [],
          now,
        });
        return json(dashboardMetricsBody(metrics));
      },
    },
  },
});
