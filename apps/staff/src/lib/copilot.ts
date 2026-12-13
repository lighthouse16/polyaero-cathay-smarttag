import {
  aggregateOutboundFlights,
  bagRiskScore,
  findBagConnection,
  isConnectionFresh,
  isTransferSnapshotFresh,
  timeToActMinutes,
  transferMetrics,
} from "./transferControl";
import type { SidebarView, TransferControlSnapshot } from "./types";

export type CopilotRole = "user" | "assistant";

export type CopilotMessageStatus =
  | "streaming"
  | "complete"
  | "stopped"
  | "error";

export type CopilotSourceMode =
  | "upstream-api"
  | "gemini-api"
  | "openai-api"
  | "snapshot-preview";

export interface CopilotMessage {
  id: string;
  role: CopilotRole;
  content: string;
  status: CopilotMessageStatus;
  steps: string[];
  thoughtLabel?: string;
  thoughtSeconds?: number;
  mode?: CopilotSourceMode;
  provider?: string;
  error?: string;
  createdAt: string;
}

export interface CopilotContextFlight {
  legId: string;
  flightNumber: string;
  destination: string;
  operatingDate: string;
  departureAt: string | null;
  transferBagCount: number;
  actionRequiredCount: number;
  atRiskCount: number;
  onTrackCount: number;
  unknownCount: number;
  riskScore: number | null;
  earliestActionAt: string | null;
  minutesToEarliestAction: number | null;
}

export interface CopilotContextBag {
  bagTag: string;
  inboundFlight: string | null;
  outboundFlight: string | null;
  outboundDestination: string | null;
  status: string;
  connectionStatus: "pending" | "transferred" | "missed" | null;
  attention: "action_required" | "at_risk" | "on_track" | "unknown";
  riskScore: number | null;
  lastKnownLocation: string;
  deadlineAt: string | null;
  minutesToAction: number | null;
  latestScanEventType: string | null;
  latestScanLocation: string | null;
  latestScanAt: string | null;
}

/**
 * PII-free, PNR-free operational transfer summary sent to the Copilot API.
 * Never includes passenger names, booking references, or seat numbers.
 */
export interface CopilotContextPayload {
  station: string;
  activeView: SidebarView;
  nowIso: string;
  snapshotAvailable: boolean;
  snapshotFresh: boolean;
  generatedAt: string | null;
  validUntil: string | null;
  source: string | null;
  missingInputs: string[];
  metrics: {
    total: number | null;
    actionRequired: number | null;
    atRisk: number | null;
    onTrack: number | null;
    unknown: number | null;
    successRatePct: number | null;
  };
  transferSuccess: {
    successful: number;
    eligible: number;
    windowStart: string;
    windowEnd: string;
  } | null;
  flights: CopilotContextFlight[];
  priorityBags: CopilotContextBag[];
}

export type CopilotStreamEvent =
  | { type: "meta"; mode: CopilotSourceMode; provider?: string }
  | { type: "thought_step"; step: string; label?: string }
  | { type: "text_delta"; delta: string }
  | { type: "done"; elapsedSeconds?: number }
  | { type: "error"; message: string };

export interface CopilotStarterPrompt {
  id: string;
  label: string;
  icon: "compare" | "arrows" | "trend" | "document";
}

export const DEFAULT_COPILOT_PROMPTS: readonly CopilotStarterPrompt[] = [
  {
    id: "flight-risk-compare",
    label: "Why is CX255 at higher risk than CX777?",
    icon: "compare",
  },
  {
    id: "prioritise-bags",
    label: "Which bags should we prioritise now?",
    icon: "arrows",
  },
  {
    id: "recovery-summary",
    label: "Summarise today's recovery performance.",
    icon: "trend",
  },
  {
    id: "upcoming-risks",
    label: "Any upcoming transfer risks in the next hour?",
    icon: "document",
  },
];

export function resolveCopilotEndpoint(): string {
  const configured = process.env.NEXT_PUBLIC_COPILOT_API_URL?.trim();
  if (configured) return configured;
  return "/api/v1/copilot/chat";
}

const ATTENTION_PRIORITY: Record<CopilotContextBag["attention"], number> = {
  action_required: 0,
  at_risk: 1,
  unknown: 2,
  on_track: 3,
};

export function buildSanitizedCopilotContext(input: {
  snapshot: TransferControlSnapshot | null;
  now: Date;
  activeView: SidebarView;
  station?: string;
}): CopilotContextPayload {
  const { snapshot, now, activeView, station = "HKG · T1" } = input;
  const nowIso = now.toISOString();

  if (!snapshot || snapshot.availability === "unavailable") {
    return {
      station,
      activeView,
      nowIso,
      snapshotAvailable: false,
      snapshotFresh: false,
      generatedAt: snapshot?.generatedAt ?? null,
      validUntil: snapshot?.validUntil ?? null,
      source: snapshot?.source ?? null,
      missingInputs: snapshot?.missingInputs ?? ["transfer_control_snapshot"],
      metrics: {
        total: null,
        actionRequired: null,
        atRisk: null,
        onTrack: null,
        unknown: null,
        successRatePct: null,
      },
      transferSuccess: null,
      flights: [],
      priorityBags: [],
    };
  }

  const snapshotFresh = isTransferSnapshotFresh(snapshot, now);
  const metrics = transferMetrics(snapshot, now);
  const legById = new Map(snapshot.legs.map((leg) => [leg.id, leg]));

  const flights: CopilotContextFlight[] = aggregateOutboundFlights(
    snapshot,
    now,
  )
    .map((item) => {
      const departureAt =
        item.leg.estimatedDepartureAt ?? item.leg.scheduledDepartureAt;
      const minutesToEarliestAction = item.earliestActionAt
        ? Math.round((Date.parse(item.earliestActionAt) - now.getTime()) / 60_000)
        : null;
      return {
        legId: item.leg.id,
        flightNumber: item.leg.flightNumber,
        destination: item.leg.destination,
        operatingDate: item.leg.operatingDate,
        departureAt,
        transferBagCount: item.transferBagCount,
        actionRequiredCount: item.actionRequiredCount,
        atRiskCount: item.atRiskCount,
        onTrackCount: item.onTrackCount,
        unknownCount: item.unknownCount,
        riskScore: item.riskScore,
        earliestActionAt: item.earliestActionAt,
        minutesToEarliestAction,
      };
    })
    .sort((a, b) => {
      if (b.actionRequiredCount !== a.actionRequiredCount) {
        return b.actionRequiredCount - a.actionRequiredCount;
      }
      if ((b.riskScore ?? -1) !== (a.riskScore ?? -1)) {
        return (b.riskScore ?? -1) - (a.riskScore ?? -1);
      }
      return b.atRiskCount - a.atRiskCount;
    })
    .slice(0, 24);

  const priorityBags: CopilotContextBag[] = snapshot.bags
    .map((bag) => {
      const conn = findBagConnection(snapshot, bag.tag_number);
      const inbound = conn ? legById.get(conn.inboundLegId) : undefined;
      const outbound = conn ? legById.get(conn.outboundLegId) : undefined;
      const connFresh = conn ? isConnectionFresh(snapshot, conn, now) : false;
      const attention: CopilotContextBag["attention"] =
        conn && connFresh ? conn.attention : "unknown";
      const mins = conn ? timeToActMinutes(conn.deadline, now) : null;
      const latestEvent = bag.events.length
        ? bag.events[bag.events.length - 1]
        : null;
      return {
        bagTag: bag.tag_number,
        inboundFlight: inbound?.flightNumber ?? null,
        outboundFlight: outbound?.flightNumber ?? bag.flight_number ?? null,
        outboundDestination:
          outbound?.destination ?? bag.arrival_airport ?? null,
        status: bag.status,
        connectionStatus: conn?.status ?? null,
        attention,
        riskScore: bagRiskScore(snapshot, bag.tag_number, now),
        lastKnownLocation: bag.last_known_location,
        deadlineAt: conn?.deadline?.at ?? null,
        minutesToAction: mins !== null ? Math.round(mins) : null,
        latestScanEventType: latestEvent?.event_type ?? null,
        latestScanLocation: latestEvent?.location_code ?? null,
        latestScanAt: latestEvent?.timestamp ?? null,
      };
    })
    .sort((a, b) => {
      const pa = ATTENTION_PRIORITY[a.attention];
      const pb = ATTENTION_PRIORITY[b.attention];
      if (pa !== pb) return pa - pb;
      const ma = a.minutesToAction ?? Number.POSITIVE_INFINITY;
      const mb = b.minutesToAction ?? Number.POSITIVE_INFINITY;
      if (ma !== mb) return ma - mb;
      return (b.riskScore ?? -1) - (a.riskScore ?? -1);
    })
    .slice(0, 24);

  return {
    station,
    activeView,
    nowIso,
    snapshotAvailable: true,
    snapshotFresh,
    generatedAt: snapshot.generatedAt,
    validUntil: snapshot.validUntil,
    source: snapshot.source,
    missingInputs: snapshot.missingInputs,
    metrics: {
      total: metrics.total,
      actionRequired: metrics.actionRequired,
      atRisk: metrics.atRisk,
      onTrack: metrics.onTrack,
      unknown: metrics.unknown,
      successRatePct:
        metrics.success !== null ? Math.round(metrics.success * 10) / 10 : null,
    },
    transferSuccess: snapshot.transferSuccess
      ? {
          successful: snapshot.transferSuccess.successful,
          eligible: snapshot.transferSuccess.eligible,
          windowStart: snapshot.transferSuccess.windowStart,
          windowEnd: snapshot.transferSuccess.windowEnd,
        }
      : null,
    flights,
    priorityBags,
  };
}

export async function streamCopilotResponse(options: {
  messages: Array<{ role: CopilotRole; content: string }>;
  context: CopilotContextPayload;
  endpoint?: string;
  signal?: AbortSignal;
  onEvent: (event: CopilotStreamEvent) => void;
}): Promise<void> {
  const endpoint = options.endpoint ?? resolveCopilotEndpoint();
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: options.messages.slice(-16),
      context: options.context,
    }),
    signal: options.signal,
  });

  if (!response.ok) {
    let detail = `Copilot request failed with HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as {
        detail?: string;
        error?: string;
      };
      if (errBody.detail) detail = errBody.detail;
      else if (errBody.error) detail = errBody.error;
    } catch {
      /* keep HTTP status fallback */
    }
    throw new Error(detail);
  }

  const contentType = response.headers.get("content-type") || "";
  if (!response.body) {
    const json = (await response.json()) as {
      content?: string;
      steps?: string[];
    };
    if (Array.isArray(json.steps)) {
      for (const step of json.steps) {
        options.onEvent({ type: "thought_step", step });
      }
    }
    if (json.content) {
      options.onEvent({ type: "text_delta", delta: json.content });
    }
    options.onEvent({ type: "done" });
    return;
  }

  if (contentType.includes("application/json")) {
    const json = (await response.json()) as {
      content?: string;
      steps?: string[];
      mode?: CopilotSourceMode;
      provider?: string;
    };
    if (json.mode) {
      options.onEvent({
        type: "meta",
        mode: json.mode,
        provider: json.provider,
      });
    }
    if (Array.isArray(json.steps)) {
      for (const step of json.steps) {
        options.onEvent({ type: "thought_step", step });
      }
    }
    if (json.content) {
      options.onEvent({ type: "text_delta", delta: json.content });
    }
    options.onEvent({ type: "done" });
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    const payload = line.startsWith("data:") ? line.slice(5).trim() : line;
    if (!payload || payload === "[DONE]") {
      if (payload === "[DONE]" && !sawDone) {
        sawDone = true;
        options.onEvent({ type: "done" });
      }
      return;
    }
    try {
      const parsed = JSON.parse(payload) as Partial<CopilotStreamEvent>;
      if (
        parsed.type === "meta" ||
        parsed.type === "thought_step" ||
        parsed.type === "text_delta" ||
        parsed.type === "done" ||
        parsed.type === "error"
      ) {
        if (parsed.type === "done") sawDone = true;
        options.onEvent(parsed as CopilotStreamEvent);
        return;
      }
      // Support raw OpenAI-compatible SSE payloads if pointed directly at an LLM backend
      const openAiDelta = (
        parsed as {
          choices?: Array<{
            delta?: { content?: string; reasoning_content?: string };
          }>;
        }
      ).choices?.[0]?.delta;
      if (openAiDelta?.reasoning_content) {
        options.onEvent({
          type: "thought_step",
          step: openAiDelta.reasoning_content,
        });
      }
      if (openAiDelta?.content) {
        options.onEvent({ type: "text_delta", delta: openAiDelta.content });
      }
    } catch {
      options.onEvent({ type: "text_delta", delta: payload });
    }
  };

  for (
    let chunk = await reader.read();
    !chunk.done;
    chunk = await reader.read()
  ) {
    buffer += decoder.decode(chunk.value, { stream: true });
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      processLine(line);
      newlineIndex = buffer.indexOf("\n");
    }
  }

  const tail = buffer + decoder.decode();
  if (tail.trim()) {
    processLine(tail);
  }
  if (!sawDone) {
    options.onEvent({ type: "done" });
  }
}

function formatFlightBullet(flight: CopilotContextFlight): string {
  const riskLabel =
    flight.riskScore !== null ? `risk ${Math.round(flight.riskScore)}` : "risk unassessed";
  const deadlineNote =
    flight.minutesToEarliestAction !== null
      ? `, tightest deadline ${flight.minutesToEarliestAction >= 0 ? `in ${flight.minutesToEarliestAction}m` : `${Math.abs(flight.minutesToEarliestAction)}m overdue`}`
      : "";
  return `- **${flight.flightNumber}** -> **${flight.destination}** · ${flight.transferBagCount} bags (${flight.actionRequiredCount} action required, ${flight.atRiskCount} at risk, ${riskLabel}${deadlineNote})`;
}

/** Synthesize deterministic Copilot thought trace and briefing from snapshot context. */
export function buildPreviewCopilotPlan(
  query: string,
  context: CopilotContextPayload | null,
): { steps: string[]; text: string } {
  const lower = query.toLowerCase();

  if (!context || !context.snapshotAvailable) {
    const missingText =
      context?.missingInputs?.length
        ? context.missingInputs.join(", ")
        : "live transfer manifest and schedule";
    return {
      steps: [
        "Checking HKG transfer telemetry feed",
        `Verifying upstream snapshot availability (${missingText})`,
        "Checking external LLM provider environment configuration",
      ],
      text: [
        "No active transfer telemetry snapshot is currently loaded in this workspace, so I cannot read live flight or bag records for that question yet.",
        "",
        `- **Missing operational inputs:** \`${missingText}\``,
        "- **Preview mode active:** Attach `COPILOT_API_URL`, `GEMINI_API_KEY`, or `OPENAI_API_KEY` on the server when ready to connect your live LLM backend.",
        "",
        "Once a live Cloud Run snapshot or QA fixture is loaded, ask again and I will rank flights, deadlines, and bag interventions directly from the active feed.",
      ].join("\n"),
    };
  }

  const flights = context.flights;
  const bags = context.priorityBags;
  const { total, actionRequired, atRisk, onTrack, successRatePct } =
    context.metrics;
  const urgentBags = bags.filter(
    (b) => b.attention === "action_required" || b.attention === "at_risk",
  );

  const mentionedCodes = Array.from(
    new Set(query.toUpperCase().match(/\b[A-Z]{2}\d{2,4}\b/g) ?? []),
  );

  if (
    mentionedCodes.length >= 1 &&
    (lower.includes("compare") ||
      lower.includes("why") ||
      lower.includes("risk") ||
      mentionedCodes.length >= 2)
  ) {
    const matched = mentionedCodes
      .map((code) => flights.find((f) => f.flightNumber === code))
      .filter((f): f is CopilotContextFlight => Boolean(f));

    if (matched.length > 0) {
      const steps = [
        `Inspecting outbound connection profile for ${mentionedCodes.join(" vs ")}`,
        `Comparing action-required counts and handling cutoffs across ${flights.length} HKG departures`,
        "Synthesising grounded operational drivers",
      ];
      const missingCodes = mentionedCodes.filter(
        (code) => !flights.some((f) => f.flightNumber === code),
      );
      const lines = [
        `Grounded comparison from the current **${context.station}** snapshot (${context.snapshotFresh ? "fresh" : "stale"} telemetry):`,
        "",
        ...matched.map(formatFlightBullet),
      ];
      if (missingCodes.length > 0) {
        lines.push(
          `- **Not present in active snapshot:** ${missingCodes.join(", ")} (no active transfer connections loaded).`,
        );
      }
      const primary = matched[0];
      const topBagForPrimary = urgentBags.find(
        (b) => b.outboundFlight === primary.flightNumber,
      );
      if (topBagForPrimary) {
        lines.push(
          "",
          `**Immediate focus:** Bag **${topBagForPrimary.bagTag}** for **${primary.flightNumber}** (last scan at \`${topBagForPrimary.lastKnownLocation}\`${topBagForPrimary.minutesToAction !== null ? `, deadline ${topBagForPrimary.minutesToAction}m` : ""}).`,
        );
      }
      return { steps, text: lines.join("\n") };
    }
  }

  if (
    lower.includes("priorit") ||
    lower.includes("which bag") ||
    lower.includes("next hour") ||
    lower.includes("upcoming")
  ) {
    const horizonBags = lower.includes("hour")
      ? urgentBags.filter(
          (b) => b.minutesToAction !== null && b.minutesToAction <= 60,
        )
      : urgentBags;
    const list = (horizonBags.length > 0 ? horizonBags : bags).slice(0, 4);

    return {
      steps: [
        `Scanning ${bags.length} tracked bags in ${context.station} snapshot`,
        "Sorting by intervention deadline, attention tier, and risk score",
        "Preparing apron dispatch priority queue",
      ],
      text:
        list.length === 0
          ? "No transfer bags are currently loaded in this snapshot."
          : [
              `Top transfer priorities from **${context.station}** (${actionRequired ?? 0} action required · ${atRisk ?? 0} at risk):`,
              "",
              ...list.map((bag) => {
                const timing =
                  bag.minutesToAction !== null
                    ? bag.minutesToAction >= 0
                      ? `${bag.minutesToAction}m remaining`
                      : `${Math.abs(bag.minutesToAction)}m past cutoff`
                    : "no cutoff timestamp";
                return `- **${bag.bagTag}** (${bag.attention.replace("_", " ")}) -> **${bag.outboundFlight ?? "Unassigned"}** · at \`${bag.lastKnownLocation}\` · ${timing}`;
              }),
            ].join("\n"),
    };
  }

  if (
    lower.includes("performance") ||
    lower.includes("recover") ||
    lower.includes("summaris") ||
    lower.includes("summariz")
  ) {
    const transferLine = context.transferSuccess
      ? `${context.transferSuccess.successful} of ${context.transferSuccess.eligible} eligible connections transferred (${successRatePct ?? "N/A"}%)`
      : successRatePct !== null
        ? `${successRatePct}% connection transfer rate`
        : "Transfer success population unavailable in current snapshot";
    const topFlight = flights[0];
    return {
      steps: [
        `Reading live HKG recovery metrics (${total ?? 0} active connections)`,
        "Evaluating recovery throughput and pending workload",
        "Drafting concise shift summary",
      ],
      text: [
        `Shift transfer snapshot for **${context.station}** (${context.snapshotFresh ? "fresh" : "stale"} · source \`${context.source ?? "unknown"}\`):`,
        "",
        `- **Overall rate:** ${transferLine}`,
        `- **Active queue:** ${total ?? 0} total · **${actionRequired ?? 0} action required** · **${atRisk ?? 0} at risk** · ${onTrack ?? 0} on track`,
        topFlight
          ? `- **Highest pressure flight:** ${formatFlightBullet(topFlight).slice(2)}`
          : "- **Outbound pressure:** No outbound legs require intervention.",
      ].join("\n"),
    };
  }

  return {
    steps: [
      `Reading ${context.station} transfer snapshot (${total ?? 0} connections)`,
      "Identifying tightest outbound departures and bags needing dispatch",
      "Formatting operational briefing",
    ],
    text: [
      `Current **${context.station}** snapshot overview (${total ?? 0} tracked connections · ${actionRequired ?? 0} action required · ${atRisk ?? 0} at risk):`,
      "",
      ...(flights.length > 0
        ? flights.slice(0, 3).map(formatFlightBullet)
        : ["- No outbound departures currently contain transfer bags."]),
      "",
      urgentBags.length > 0
        ? `**Next priority bag:** **${urgentBags[0].bagTag}** for **${urgentBags[0].outboundFlight ?? "outbound"}** (${urgentBags[0].minutesToAction !== null ? `${urgentBags[0].minutesToAction}m remaining` : "check manifest"}).`
        : "**Queue status:** All tracked connections are currently on track.",
    ].join("\n"),
  };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const id = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Stream Copilot reasoning steps and answer purely in-browser with no backend request. */
export async function streamStaticCopilotResponse(options: {
  messages: Array<{ role: CopilotRole; content: string }>;
  context: CopilotContextPayload;
  signal?: AbortSignal;
  onEvent: (event: CopilotStreamEvent) => void;
}): Promise<void> {
  const query = options.messages[options.messages.length - 1]?.content ?? "";
  const plan = buildPreviewCopilotPlan(query, options.context);

  options.onEvent({
    type: "meta",
    mode: "snapshot-preview",
    provider: "Snapshot Preview",
  });

  for (const step of plan.steps) {
    if (options.signal?.aborted) return;
    options.onEvent({ type: "thought_step", step });
    await delay(120, options.signal);
  }

  const tokens = plan.text.split(/(\s+)/);
  let chunk = "";
  for (let i = 0; i < tokens.length; i += 1) {
    if (options.signal?.aborted) return;
    chunk += tokens[i];
    if (i % 4 === 3 || i === tokens.length - 1) {
      options.onEvent({ type: "text_delta", delta: chunk });
      chunk = "";
      await delay(18, options.signal);
    }
  }

  options.onEvent({ type: "done" });
}
