import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSanitizedCopilotContext } from "../src/lib/copilot";
import { cachedRead, clearReadCache } from "../src/lib/readCache";
import { buildStaticDemoBags, buildStaticTransferSnapshot } from "../src/lib/staticDemoData";

afterEach(() => {
  clearReadCache();
  vi.restoreAllMocks();
});

describe("engineering benchmarks (offline, synthetic snapshot)", () => {
  it("measures UTF-8 JSON payload size reduction for buildSanitizedCopilotContext", () => {
    const anchorIso = "2026-12-13T05:15:32Z";
    const anchor = new Date(anchorIso);
    const bags = buildStaticDemoBags(anchor.getTime());
    const snapshot = buildStaticTransferSnapshot(bags, anchor);
    const context = buildSanitizedCopilotContext({
      snapshot,
      now: anchor,
      activeView: "transfer_control",
    });

    const snapshotJson = JSON.stringify(snapshot);
    const contextJson = JSON.stringify(context);
    const snapshotBytes = Buffer.byteLength(snapshotJson, "utf8");
    const contextBytes = Buffer.byteLength(contextJson, "utf8");
    const reductionPct = ((snapshotBytes - contextBytes) / snapshotBytes) * 100;

    console.log(
      JSON.stringify({
        benchmark: "copilot_context_payload",
        anchor: anchorIso,
        bagRecords: snapshot.bags.length,
        flightSummaries: context.flights.length,
        priorityBags: context.priorityBags.length,
        snapshotBytes,
        contextBytes,
        reductionPct: Number(reductionPct.toFixed(2)),
      }),
    );

    expect(snapshot.bags).toHaveLength(1000);
    expect(context.flights).toHaveLength(7);
    expect(context.priorityBags).toHaveLength(24);
    expect(contextBytes).toBeLessThan(snapshotBytes);
    expect(reductionPct).toBeGreaterThan(99);
  });

  it("coalesces 100 concurrent reads for the same key into one upstream loader execution", async () => {
    let executions = 0;
    const load = vi.fn(async () => {
      executions += 1;
      await Promise.resolve();
      return { ok: true, count: 1000 };
    });

    const results = await Promise.all(
      Array.from({ length: 100 }, () => cachedRead("benchmark:transfers", 15_000, load)),
    );

    console.log(
      JSON.stringify({
        benchmark: "read_cache_coalescing",
        concurrentReads: results.length,
        upstreamExecutions: executions,
      }),
    );

    expect(executions).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(100);
    expect(results.every((item) => item === results[0])).toBe(true);
  });
});
