import { describe, expect, it } from "vitest";
import {
  applyStaticBagAction,
  buildStaticDemoBags,
  buildStaticPerformanceReport,
  buildStaticTransferSnapshot,
  DEMO_LOOP_SECONDS,
  resolveStaticShiftAnchorMs,
} from "../src/lib/staticDemoData";
import {
  aggregateOutboundFlights,
  isTransferSnapshotFresh,
  timeToActMinutes,
  transferMetrics,
} from "../src/lib/transferControl";
import { validateRecoveryPerformanceReport } from "../src/lib/performance";
import {
  buildSanitizedCopilotContext,
  streamStaticCopilotResponse,
  type CopilotStreamEvent,
} from "../src/lib/copilot";
import { flightAttention } from "../src/components/transfer/OutboundFlightQueue";
import { formatLiveTimeToAct } from "../src/components/transfer/WorkbenchMetrics";

describe("static portfolio demo dataset & looping shift clock", () => {
  const anchorMs = resolveStaticShiftAnchorMs(Date.parse("2026-12-13T05:15:32Z"));
  const anchorNow = new Date(anchorMs);

  it("generates 1,000 PII-free realistic HKG bags and maintains snapshot freshness across full loop", () => {
    const bags = buildStaticDemoBags(anchorMs);
    expect(bags).toHaveLength(1000);
    expect(new Set(bags.map((b) => b.tag_number)).size).toBe(1000);

    const snapshot = buildStaticTransferSnapshot(bags, anchorNow);
    expect(snapshot.availability).toBe("available");
    expect(snapshot.transferSuccess?.eligible).toBeGreaterThan(0);

    for (const sec of [0, 60, 90, DEMO_LOOP_SECONDS - 1, 0]) {
      const clock = new Date(anchorMs + sec * 1000);
      expect(isTransferSnapshotFresh(snapshot, clock)).toBe(true);
      const flights = aggregateOutboundFlights(snapshot, clock);
      expect(flights).toHaveLength(7);

      const attentions = new Set(flights.map(flightAttention));
      expect(attentions).toEqual(new Set(["Action required", "At risk", "On track"]));

      for (const conn of snapshot.connections) {
        const mins = timeToActMinutes(conn.deadline, clock);
        expect(mins).not.toBeNull();
        expect(mins!).toBeGreaterThan(0);
      }
    }

    const cx255Start = aggregateOutboundFlights(snapshot, anchorNow).find(
      (f) => f.leg.flightNumber === "CX255",
    )!;
    const startMs = Date.parse(cx255Start.earliestActionAt!) - anchorMs;
    const endMs =
      Date.parse(cx255Start.earliestActionAt!) -
      (anchorMs + (DEMO_LOOP_SECONDS - 1) * 1000);
    expect(formatLiveTimeToAct(startMs).urgency).toBe("active");
    expect(formatLiveTimeToAct(endMs).urgency).toBe("urgent");
  });

  it("produces valid 24h, 7d, 30d, and single-flight Performance cohorts cleanly", () => {
    const bags = buildStaticDemoBags(anchorMs);
    const snapshot = buildStaticTransferSnapshot(bags, anchorNow);
    const cx251Leg = snapshot.legs.find((l) => l.flightNumber === "CX251" && l.origin === "HKG")!;

    for (const window of ["24h", "7d", "30d"] as const) {
      const report = buildStaticPerformanceReport(
        bags,
        { window, station: "HKG", outboundLegId: "all" },
        anchorNow,
      );
      expect(report.availability).toBe("available");
      expect(validateRecoveryPerformanceReport(report)).toBe(true);
      expect(report.trend.length).toBeGreaterThan(0);
      expect(report.businessImpact.every((item) => item.value !== null && item.value > 0)).toBe(true);
    }

    const singleFlight = buildStaticPerformanceReport(
      bags,
      { window: "7d", station: "HKG", outboundLegId: cx251Leg.id },
      anchorNow,
    );
    expect(singleFlight.outboundImpact.length).toBeGreaterThan(0);
    expect(singleFlight.outboundImpact.every((r) => r.flightNumber === "CX251")).toBe(true);
  });

  it("supports interactive custody scan, load, and risk actions without breaking loop wrap", () => {
    const initialBags = buildStaticDemoBags(anchorMs);
    const initialSnap = buildStaticTransferSnapshot(initialBags, anchorNow);
    const initialMetrics = transferMetrics(initialSnap, anchorNow);

    const scanned = applyStaticBagAction(initialBags, "0160892014", "scan", anchorMs, {
      eventType: "RECOVERY_IN_PROGRESS",
    });
    expect(scanned.notice).toContain("Transfer scan recorded");
    expect(
      scanned.bags.find((b) => b.tag_number === "0160892014")?.status,
    ).toBe("RECOVERY_IN_PROGRESS");

    const loaded = applyStaticBagAction(scanned.bags, "0160892014", "load", anchorMs);
    const loadedSnap = buildStaticTransferSnapshot(loaded.bags, anchorNow);
    const loadedMetrics = transferMetrics(loadedSnap, anchorNow);
    expect(loadedMetrics.actionRequired!).toBe(initialMetrics.actionRequired! - 1);
    expect(loadedMetrics.onTrack!).toBe(initialMetrics.onTrack! + 1);
    expect(isTransferSnapshotFresh(loadedSnap, anchorNow)).toBe(true);

    const risked = applyStaticBagAction(loaded.bags, "0168998326", "risk", anchorMs, {
      transferMinutes: 28,
    });
    expect(risked.notice).toContain("AI risk score");
    expect(risked.bags.find((b) => b.tag_number === "0168998326")?.risk_score).toBe(88);
  });

  it("streams offline Copilot comparisons grounded in static snapshot context", async () => {
    const bags = buildStaticDemoBags(anchorMs);
    const snapshot = buildStaticTransferSnapshot(bags, anchorNow);
    const context = buildSanitizedCopilotContext({
      snapshot,
      now: anchorNow,
      activeView: "transfer-control",
    });
    const events: CopilotStreamEvent[] = [];
    await streamStaticCopilotResponse({
      messages: [{ role: "user", content: "Why is CX255 at higher risk than CX777?" }],
      context,
      onEvent: (ev) => events.push(ev),
    });
    expect(events[0]?.type).toBe("meta");
    expect(events.some((e) => e.type === "thought_step")).toBe(true);
    expect(events[events.length - 1]?.type).toBe("done");
    const reply = events
      .filter((e): e is Extract<CopilotStreamEvent, { type: "text_delta" }> => e.type === "text_delta")
      .map((e) => e.delta)
      .join("");
    expect(reply).toContain("CX255");
    expect(reply).toContain("CX777");
  });
});
