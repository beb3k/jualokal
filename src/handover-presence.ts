import { haversineDistanceKm } from "./buyer-domain";
import type { MapPoint } from "./map-points";

export const HANDOVER_PRESENCE_RADIUS_METERS = 10;
export const HANDOVER_MAX_USABLE_ACCURACY_METERS = 25;

export type PresenceResultCode =
  | "eligible"
  | "outside_radius"
  | "poor_accuracy"
  | "permission_denied"
  | "unavailable"
  | "outside_window";

export type PresenceSource = "device" | "demo_helper";

// Privacy boundary: stores only the outcome, timestamp, and reported accuracy
// (in meters) — never raw latitude or longitude coordinates.
export type HandoverPresenceRecord = {
  eligible: boolean;
  result: PresenceResultCode;
  timestampMs: number;
  accuracyM: number | null;
  source: PresenceSource;
};

export type DemoPresenceHelperPreset =
  | "eligible_5m"
  | "boundary_10m"
  | "outside_11m"
  | "poor_accuracy_35m"
  | "permission_denied";

export const DEMO_PRESENCE_HELPER_PRESETS: ReadonlyArray<{
  value: DemoPresenceHelperPreset;
  label: string;
}> = [
  {
    value: "eligible_5m",
    label: "Inside 10 m zone (5 m away, 6 m accuracy — eligible)",
  },
  {
    value: "boundary_10m",
    label: "Exact 10 m boundary (10 m away, 8 m accuracy — eligible)",
  },
  {
    value: "outside_11m",
    label: "Just outside 10 m zone (11 m away, 8 m accuracy — rejected)",
  },
  {
    value: "poor_accuracy_35m",
    label: "Poor GPS accuracy (35 m accuracy — step outdoors & retry)",
  },
  {
    value: "permission_denied",
    label: "Location permission denied (confirmation unavailable)",
  },
];

export type PresenceEvaluation = {
  record: HandoverPresenceRecord;
  message: string;
};

export function isValidDemoPresencePreset(
  value: unknown,
): value is DemoPresenceHelperPreset {
  return (
    value === "eligible_5m" ||
    value === "boundary_10m" ||
    value === "outside_11m" ||
    value === "poor_accuracy_35m" ||
    value === "permission_denied"
  );
}

export function isWithinAgreedHandoverWindow(
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number,
): boolean {
  return (
    Number.isFinite(windowStartMs) &&
    Number.isFinite(windowEndMs) &&
    nowMs >= windowStartMs &&
    nowMs <= windowEndMs
  );
}

export function isPresenceEligibleForWindow(
  presence: HandoverPresenceRecord | null | undefined,
  windowStartMs: number,
  windowEndMs: number,
): boolean {
  if (!presence || !presence.eligible) return false;
  return isWithinAgreedHandoverWindow(
    windowStartMs,
    windowEndMs,
    presence.timestampMs,
  );
}

function roundMeters(value: number): number {
  return Math.round(value * 10) / 10;
}

export function evaluateDevicePresenceReading(params: {
  handoverPoint: MapPoint;
  devicePoint: MapPoint | null;
  accuracyM: number | null;
  permissionDenied: boolean;
  windowStartMs: number;
  windowEndMs: number;
  nowMs: number;
}): PresenceEvaluation {
  const {
    handoverPoint,
    devicePoint,
    accuracyM,
    permissionDenied,
    windowStartMs,
    windowEndMs,
    nowMs,
  } = params;

  if (!isWithinAgreedHandoverWindow(windowStartMs, windowEndMs, nowMs)) {
    return {
      record: {
        eligible: false,
        result: "outside_window",
        timestampMs: nowMs,
        accuracyM: null,
        source: "device",
      },
      message:
        "Presence check is only available during the agreed 30-minute handover window.",
    };
  }

  if (permissionDenied) {
    return {
      record: {
        eligible: false,
        result: "permission_denied",
        timestampMs: nowMs,
        accuracyM: null,
        source: "device",
      },
      message:
        "Location permission was denied. Enable one-time location access in your browser settings to verify presence and unlock handover confirmation.",
    };
  }

  if (
    !devicePoint ||
    accuracyM === null ||
    !Number.isFinite(accuracyM) ||
    accuracyM <= 0
  ) {
    return {
      record: {
        eligible: false,
        result: "unavailable",
        timestampMs: nowMs,
        accuracyM: null,
        source: "device",
      },
      message:
        "Could not obtain a usable location reading. Step outdoors and try again.",
    };
  }

  const reportedAccuracyM = roundMeters(accuracyM);
  if (accuracyM > HANDOVER_MAX_USABLE_ACCURACY_METERS) {
    return {
      record: {
        eligible: false,
        result: "poor_accuracy",
        timestampMs: nowMs,
        accuracyM: reportedAccuracyM,
        source: "device",
      },
      message: `Reported accuracy (${reportedAccuracyM} m) is poorer than ${HANDOVER_MAX_USABLE_ACCURACY_METERS} m. Step outdoors for a clearer GPS signal and retry.`,
    };
  }

  const distanceM = haversineDistanceKm(handoverPoint, devicePoint) * 1000;
  if (!Number.isFinite(distanceM) || distanceM > HANDOVER_PRESENCE_RADIUS_METERS) {
    return {
      record: {
        eligible: false,
        result: "outside_radius",
        timestampMs: nowMs,
        accuracyM: reportedAccuracyM,
        source: "device",
      },
      message: `You are outside the ${HANDOVER_PRESENCE_RADIUS_METERS} m handover confirmation area. Move closer to the agreed Handover Point and retry.`,
    };
  }

  return {
    record: {
      eligible: true,
      result: "eligible",
      timestampMs: nowMs,
      accuracyM: reportedAccuracyM,
      source: "device",
    },
    message: `Presence verified within ${HANDOVER_PRESENCE_RADIUS_METERS} m of the Handover Point (reported accuracy ${reportedAccuracyM} m).`,
  };
}

export function evaluateDemoPresenceHelperPreset(params: {
  preset: DemoPresenceHelperPreset;
  windowStartMs: number;
  windowEndMs: number;
  nowMs: number;
}): PresenceEvaluation {
  const { preset, windowStartMs, windowEndMs, nowMs } = params;

  if (!isWithinAgreedHandoverWindow(windowStartMs, windowEndMs, nowMs)) {
    return {
      record: {
        eligible: false,
        result: "outside_window",
        timestampMs: nowMs,
        accuracyM: null,
        source: "demo_helper",
      },
      message:
        "Presence check is only available during the agreed 30-minute handover window.",
    };
  }

  if (preset === "permission_denied") {
    return {
      record: {
        eligible: false,
        result: "permission_denied",
        timestampMs: nowMs,
        accuracyM: null,
        source: "demo_helper",
      },
      message:
        "Location permission was denied. Real handover confirmation remains unavailable until location access is granted.",
    };
  }

  if (preset === "poor_accuracy_35m") {
    return {
      record: {
        eligible: false,
        result: "poor_accuracy",
        timestampMs: nowMs,
        accuracyM: 35,
        source: "demo_helper",
      },
      message: `Reported accuracy (35 m) is poorer than ${HANDOVER_MAX_USABLE_ACCURACY_METERS} m. Step outdoors for a clearer GPS signal and retry.`,
    };
  }

  if (preset === "outside_11m") {
    return {
      record: {
        eligible: false,
        result: "outside_radius",
        timestampMs: nowMs,
        accuracyM: 8,
        source: "demo_helper",
      },
      message: `You are outside the ${HANDOVER_PRESENCE_RADIUS_METERS} m handover confirmation area. Move closer to the agreed Handover Point and retry.`,
    };
  }

  if (preset === "boundary_10m") {
    return {
      record: {
        eligible: true,
        result: "eligible",
        timestampMs: nowMs,
        accuracyM: 8,
        source: "demo_helper",
      },
      message: `Classroom demo helper: presence verified at the exact ${HANDOVER_PRESENCE_RADIUS_METERS} m boundary (reported accuracy 8 m).`,
    };
  }

  return {
    record: {
      eligible: true,
      result: "eligible",
      timestampMs: nowMs,
      accuracyM: 6,
      source: "demo_helper",
    },
    message: `Classroom demo helper: presence verified within ${HANDOVER_PRESENCE_RADIUS_METERS} m (reported accuracy 6 m).`,
  };
}
