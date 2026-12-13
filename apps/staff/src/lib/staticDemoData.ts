import {
  buildLiveRecoveryPerformance,
  buildLiveTransferSnapshot,
  type BackendBag,
  type BackendScanEvent,
} from "./liveTransferAdapter";
import { validateTransferSnapshot } from "./transferControl";
import type {
  PerformanceFilterState,
  RecoveryPerformanceReport,
  TransferControlSnapshot,
} from "./types";

export const DEMO_LOOP_SECONDS = 180;
const CX255_DEMO_CUTOFF_OFFSET_MS = (16 * 60 + 30) * 1000; // Crosses 15m00s urgent threshold mid-loop
const CX255_DEMO_DEP_OFFSET_MS = CX255_DEMO_CUTOFF_OFFSET_MS + 20 * 60_000;
const DEMO_SOURCE_LABEL = "Demo Showcase · HKG T1 Static Snapshot";

interface StaticFlightSpec {
  flightNumber: string;
  destination: string;
  totalBags: number;
  actionCount: number;
  atRiskCount: number;
  loadedCount: number;
  baseActionRisk: number;
  baseAtRisk: number;
  connectionRange: [number, number];
}

// ponytail: deterministic 1,000-bag portfolio cohort replacing the retired Cloud Run + RDS backend;
// restore remote fetch in page.tsx/PerformanceDashboard.tsx if live API infrastructure returns.
const STATIC_FLIGHT_SPECS: readonly StaticFlightSpec[] = [
  {
    flightNumber: "CX255",
    destination: "NKG",
    totalBags: 110,
    actionCount: 22,
    atRiskCount: 18,
    loadedCount: 20,
    baseActionRisk: 83,
    baseAtRisk: 54,
    connectionRange: [28, 38],
  },
  {
    flightNumber: "CX251",
    destination: "LHR",
    totalBags: 190,
    actionCount: 36,
    atRiskCount: 32,
    loadedCount: 40,
    baseActionRisk: 81,
    baseAtRisk: 52,
    connectionRange: [34, 48],
  },
  {
    flightNumber: "CX711",
    destination: "SIN",
    totalBags: 170,
    actionCount: 22,
    atRiskCount: 30,
    loadedCount: 42,
    baseActionRisk: 76,
    baseAtRisk: 50,
    connectionRange: [38, 55],
  },
  {
    flightNumber: "CX701",
    destination: "BKK",
    totalBags: 160,
    actionCount: 16,
    atRiskCount: 28,
    loadedCount: 40,
    baseActionRisk: 73,
    baseAtRisk: 48,
    connectionRange: [40, 62],
  },
  {
    flightNumber: "CX548",
    destination: "NRT",
    totalBags: 140,
    actionCount: 0,
    atRiskCount: 44,
    loadedCount: 38,
    baseActionRisk: 0,
    baseAtRisk: 58,
    connectionRange: [52, 78],
  },
  {
    flightNumber: "CX888",
    destination: "YVR",
    totalBags: 130,
    actionCount: 0,
    atRiskCount: 28,
    loadedCount: 40,
    baseActionRisk: 0,
    baseAtRisk: 48,
    connectionRange: [65, 92],
  },
  {
    flightNumber: "CX777",
    destination: "CGK",
    totalBags: 100,
    actionCount: 0,
    atRiskCount: 0,
    loadedCount: 45,
    baseActionRisk: 0,
    baseAtRisk: 22,
    connectionRange: [85, 110],
  },
];

const ACTION_STATUSES = ["MISROUTED", "MISSING", "RECOVERY_IN_PROGRESS"] as const;
const LOCATIONS_BY_STATUS: Record<string, { code: string; station: string; scanner: string }> = {
  MISROUTED: {
    code: "HKG-TRANSFER-STAGING-AREA",
    station: "HKIA T1 Transfer Staging Area",
    scanner: "RFID_GATE",
  },
  MISSING: {
    code: "HKG-T1-SORT-BELT-04",
    station: "HKIA BHS Sortation Belt 4",
    scanner: "RFID_GATE",
  },
  RECOVERY_IN_PROGRESS: {
    code: "HKG-T1-TRANSFER-INTERCEPT",
    station: "HKIA T1 Apron Intercept Desk",
    scanner: "NFC_TAP",
  },
  AWAITING_SYNC: {
    code: "HKG-T1-TRANSFER-BELT-07",
    station: "HKIA T1 Transfer Belt 7",
    scanner: "OPTICAL_BARCODE",
  },
  TAGGED: {
    code: "HKG-T1-MAKEUP-BAY-11",
    station: "HKIA T1 Make-up Bay 11",
    scanner: "APP",
  },
  LOADED: {
    code: "HKG-T1-GATE-36-ULD",
    station: "HKIA Baggage Make-up Ramp",
    scanner: "NFC_TAP",
  },
};

const FEATURED_TAGS: Record<string, string> = {
  "CX255:0": "0160892014",
  "CX251:0": "0168998326",
  "CX777:0": "0160892012",
};

function buildBagEvents(
  tagNumber: string,
  status: string,
  flightNumber: string,
  anchorMs: number,
  seed: number,
): BackendScanEvent[] {
  const iso = (minBefore: number) =>
    new Date(anchorMs - minBefore * 60_000 - (seed % 47) * 1000).toISOString();
  const base: BackendScanEvent[] = [
    {
      id: `${tagNumber}-ev-1`,
      event_type: "TAGGED",
      timestamp: iso(115 + (seed % 25)),
      location_code: "HKG-APP",
      station_name: "Cathay SmartTag Check-In",
      scanner_type: "APP",
      notes: `SmartTag synced for ${flightNumber}`,
    },
    {
      id: `${tagNumber}-ev-2`,
      event_type: "IN_TRANSFER",
      timestamp: iso(35 + (seed % 18)),
      location_code: "HKG-T1-TRANSFER-IN",
      station_name: "HKIA T1 Transfer Infeed",
      scanner_type: "RFID_GATE",
      notes: "Feeder offload transfer scan",
    },
  ];
  const loc = LOCATIONS_BY_STATUS[status] ?? LOCATIONS_BY_STATUS.TAGGED;
  if (status !== "TAGGED") {
    base.push({
      id: `${tagNumber}-ev-3`,
      event_type: status,
      timestamp: iso(8 + (seed % 14)),
      location_code: loc.code,
      station_name: loc.station,
      scanner_type: loc.scanner,
      notes:
        status === "LOADED"
          ? `Confirmed loaded into ULD for ${flightNumber}`
          : `${status.replace(/_/g, " ")} reported at ${loc.code}`,
    });
  }
  return base;
}

/** Round real clock cleanly to the start of the current minute for deterministic HKT cutoffs. */
export function resolveStaticShiftAnchorMs(nowMs = Date.now()): number {
  return Math.floor(nowMs / 60_000) * 60_000;
}

/** Generate 1,000 realistic Cathay HKG baggage transfer records anchored to anchorMs. */
export function buildStaticDemoBags(anchorMs: number): BackendBag[] {
  const bags: BackendBag[] = [];
  let seq = 0;

  for (let fIdx = 0; fIdx < STATIC_FLIGHT_SPECS.length; fIdx++) {
    const spec = STATIC_FLIGHT_SPECS[fIdx];
    const [minConn, maxConn] = spec.connectionRange;
    const connSpan = Math.max(1, maxConn - minConn + 1);

    for (let i = 0; i < spec.totalBags; i++) {
      const idx = seq++;
      const featured = FEATURED_TAGS[`${spec.flightNumber}:${i}`];
      const tagNumber = featured ?? `01681${String(idx).padStart(5, "0")}`;

      let status: string;
      let riskScore: number;
      let riskLevel: string;
      let isRushBag = false;
      let banner = "IN TRANSFER";

      if (i < spec.actionCount) {
        status = ACTION_STATUSES[(i + fIdx) % ACTION_STATUSES.length];
        riskScore = Math.min(97, spec.baseActionRisk + ((i * 5 + fIdx * 3) % 14));
        riskLevel = "HIGH_PRIORITY";
        isRushBag = true;
        banner = status === "RECOVERY_IN_PROGRESS" ? "RECOVERY ACTIVE" : "PRIORITY TRANSFER";
      } else if (i < spec.actionCount + spec.atRiskCount) {
        status = "AWAITING_SYNC";
        riskScore = Math.min(68, spec.baseAtRisk + ((i * 3) % 10));
        riskLevel = "MEDIUM";
        banner = "TIGHT TRANSFER";
      } else if (i < spec.actionCount + spec.atRiskCount + spec.loadedCount) {
        status = "LOADED";
        riskScore = 10 + ((i + fIdx) % 12);
        riskLevel = "LOW";
        banner = "ON TRACK";
      } else {
        status = "TAGGED";
        riskScore = 12 + ((i + fIdx) % 15);
        riskLevel = "LOW";
        banner = "ON TRACK";
      }

      const loc = LOCATIONS_BY_STATUS[status] ?? LOCATIONS_BY_STATUS.TAGGED;
      const connMins = minConn + ((i * 7 + fIdx * 3) % connSpan);
      const events = buildBagEvents(tagNumber, status, spec.flightNumber, anchorMs, idx);
      const latestEventTs = events[events.length - 1]?.timestamp ?? new Date(anchorMs - 60_000).toISOString();

      bags.push({
        id: `demo-bag-${idx}`,
        dataset: "realistic-v1",
        tag_number: tagNumber,
        tag_code: `REALISTIC-HKG-${tagNumber}`,
        tag_interface: idx % 3 === 0 ? "DIGITAL_APP_TAG" : "SMARTTAG_EINK_EXCLUSIVE",
        booking_reference: "",
        passenger_name: "",
        tier_status: "",
        cabin_class: "",
        flight_number: spec.flightNumber,
        departure_airport: "HKG",
        arrival_airport: spec.destination,
        departure_time: new Date(anchorMs - 3600_000).toISOString(), // re-anchored into current shift wave
        weight_kg: 18 + (idx % 12),
        connection_minutes: connMins,
        status,
        is_tag_synced: status !== "AWAITING_SYNC",
        last_known_location: loc.code,
        is_rush_bag: isRushBag,
        risk_score: riskScore,
        risk_level: riskLevel,
        risk_factors: isRushBag
          ? [
              `Short connection (${connMins} min)`,
              `Staging hold at ${loc.code}`,
              "Peak HKG transfer bank density",
            ]
          : status === "AWAITING_SYNC"
            ? [`Transfer window (${connMins} min)`, "Pending container sortation seal"]
            : [`Healthy connection buffer (${connMins} min)`],
        recommended_action: isRushBag
          ? "PRIORITY RAMP INTERCEPT"
          : status === "AWAITING_SYNC"
            ? "MONITOR TRANSFER BELT"
            : "STANDARD TRANSFER",
        eink_banner: banner,
        updated_at: latestEventTs,
        events,
      });
    }
  }

  return bags;
}

/** Build validated static TransferControlSnapshot with live ticking deadline spread. */
export function buildStaticTransferSnapshot(
  bags: BackendBag[],
  anchorNow: Date,
): TransferControlSnapshot {
  const anchorMs = anchorNow.getTime();
  const base = buildLiveTransferSnapshot(bags, anchorNow, DEMO_SOURCE_LABEL);

  // Pull CX255 onto a 16m30s intervention cutoff so visitors see urgency cross 15m00s inside each 3m loop
  const cx255DepMs = anchorMs + CX255_DEMO_DEP_OFFSET_MS;
  const cx255DepIso = new Date(cx255DepMs).toISOString();
  const cx255CutoffIso = new Date(anchorMs + CX255_DEMO_CUTOFF_OFFSET_MS).toISOString();
  const cx255OpDate = base.legs.find((l) => l.flightNumber === "CX255")?.operatingDate;
  const cx255OutLeg = base.legs.find((l) => l.id.startsWith("out-CX255-"));

  if (!cx255OutLeg || !cx255OpDate) return base;

  const adjusted: TransferControlSnapshot = {
    ...base,
    legs: base.legs.map((leg) => {
      if (leg.id === cx255OutLeg.id) {
        return {
          ...leg,
          scheduledDepartureAt: cx255DepIso,
          estimatedDepartureAt: cx255DepIso,
        };
      }
      if (leg.id.endsWith("-CX255")) {
        const feederIdx = leg.id.charCodeAt(3) % 5;
        const arrIso = new Date(cx255DepMs - (36 + feederIdx * 4) * 60_000).toISOString();
        return {
          ...leg,
          scheduledArrivalAt: arrIso,
          estimatedArrivalAt: arrIso,
          actualArrivalAt: Date.parse(arrIso) <= anchorMs ? arrIso : null,
        };
      }
      return leg;
    }),
    bags: base.bags.map((bag) =>
      bag.flight_number === "CX255" ? { ...bag, departure_time: cx255DepIso } : bag,
    ),
    connections: base.connections.map((conn) =>
      conn.outboundLegId === cx255OutLeg.id && conn.deadline
        ? { ...conn, deadline: { ...conn.deadline, at: cx255CutoffIso } }
        : conn,
    ),
  };

  return validateTransferSnapshot(adjusted);
}

/** Build static Performance report synchronously using the exact production aggregation rules. */
export function buildStaticPerformanceReport(
  bags: BackendBag[],
  filters: PerformanceFilterState,
  anchorNow: Date,
): RecoveryPerformanceReport {
  return buildLiveRecoveryPerformance(bags, filters, anchorNow, DEMO_SOURCE_LABEL);
}

/** Apply an interactive custody scan or risk check purely in local demo state. */
export function applyStaticBagAction(
  bags: BackendBag[],
  tagNumber: string,
  kind: "scan" | "load" | "risk",
  anchorMs: number,
  options?: {
    eventType?: string;
    locationCode?: string;
    stationName?: string;
    notes?: string;
    transferMinutes?: number;
  },
): { bags: BackendBag[]; notice: string } {
  // Clamp demo timestamps to anchorMs so looping clock wraps never make new scans appear in the future
  const eventTs = new Date(anchorMs).toISOString();
  let notice = "Demo record updated.";

  const nextBags = bags.map((bag) => {
    if (bag.tag_number !== tagNumber) return bag;

    if (kind === "risk") {
      const mins = Math.max(15, Math.min(180, Math.round(options?.transferMinutes ?? bag.connection_minutes ?? 35)));
      const score = mins < 35 ? 88 : mins < 50 ? 74 : mins < 75 ? 46 : 19;
      const level = score >= 65 ? "HIGH_PRIORITY" : score >= 35 ? "MEDIUM" : "LOW";
      notice = `AI risk score evaluated (${score}/100 · demo mode).`;
      return {
        ...bag,
        connection_minutes: mins,
        risk_score: score,
        risk_level: level,
        is_rush_bag: score >= 70,
        risk_factors: [
          `Connection buffer (${mins} min)`,
          score >= 65 ? "Apron transfer staging review" : "Standard make-up bay routing",
        ],
        updated_at: eventTs,
      };
    }

    const nextEventType =
      kind === "load"
        ? "LOADED"
        : options?.eventType ||
          (["MISROUTED", "MISSING"].includes(String(bag.status || "").toUpperCase())
            ? "RECOVERY_IN_PROGRESS"
            : "TAG_TAPPED");

    const nextStatus =
      kind === "load"
        ? "LOADED"
        : nextEventType === "RECOVERY_IN_PROGRESS" || nextEventType === "TAGGED"
          ? nextEventType
          : bag.status;

    const nextLoc =
      options?.locationCode || (kind === "load" ? "HKG-T1-GATE-36-ULD" : "HKG-T1-TRANSFER");
    const nextStation =
      options?.stationName ||
      (kind === "load" ? `Outbound ${bag.flight_number} Hold` : "HKIA T1 Transfer Hub");

    const newEvent: BackendScanEvent = {
      id: `${tagNumber}-demo-${Date.now()}-${(bag.events?.length ?? 0) + 1}`,
      event_type: nextEventType,
      timestamp: eventTs,
      location_code: nextLoc,
      station_name: nextStation,
      scanner_type: "NFC_TAP",
      notes: options?.notes || "Interactive demo update",
    };

    notice =
      kind === "load"
        ? `Bag marked LOADED on ${bag.flight_number} (demo simulation updated).`
        : "Transfer scan recorded (demo simulation updated).";

    return {
      ...bag,
      status: nextStatus,
      is_tag_synced: true,
      is_rush_bag: kind === "load" ? false : bag.is_rush_bag,
      last_known_location: nextLoc,
      eink_banner: kind === "load" ? "ON TRACK" : nextStatus === "RECOVERY_IN_PROGRESS" ? "RECOVERY ACTIVE" : bag.eink_banner,
      updated_at: eventTs,
      events: [...(bag.events ?? []), newEvent],
    };
  });

  return { bags: nextBags, notice };
}
