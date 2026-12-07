import type { MemberTier } from "./trust";

export const HANDOVER_WINDOW_DURATION_MINUTES = 30;
export const HANDOVER_WINDOW_DURATION_MS = HANDOVER_WINDOW_DURATION_MINUTES * 60 * 1000;
export const HANDOVER_MIN_PROPOSED_WINDOWS = 2;
export const HANDOVER_MAX_PROPOSED_WINDOWS = 6;

export const HANDOVER_PROPOSAL_DEADLINE_MS = 4 * 60 * 60 * 1000;
export const HANDOVER_AGREEMENT_DEADLINE_MS = 24 * 60 * 60 * 1000;
export const HANDOVER_COMPLETION_ALLOWANCE_MS = 7 * 24 * 60 * 60 * 1000;
export const HANDOVER_RESCHEDULE_CUTOFF_MS = 12 * 60 * 60 * 1000;

export const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
export const HANDOVER_DAY_START_MINUTE = 7 * 60; // 07:00 WIB
export const HANDOVER_EVENING_START_MINUTE = 18 * 60; // 18:00 WIB
export const HANDOVER_DAY_END_MINUTE = 22 * 60; // 22:00 WIB

/**
 * Valid 30-minute WIB window start times covering 07:00-22:00 WIB.
 * The final slot "21:30" represents the 21:30-22:00 WIB window.
 */
export const HANDOVER_WINDOW_START_SLOTS = [
  "07:00",
  "07:30",
  "08:00",
  "08:30",
  "09:00",
  "09:30",
  "10:00",
  "10:30",
  "11:00",
  "11:30",
  "12:00",
  "12:30",
  "13:00",
  "13:30",
  "14:00",
  "14:30",
  "15:00",
  "15:30",
  "16:00",
  "16:30",
  "17:00",
  "17:30",
  "18:00",
  "18:30",
  "19:00",
  "19:30",
  "20:00",
  "20:30",
  "21:00",
  "21:30",
] as const;

export type HandoverPointKind = "public" | "front_gate";

export type HandoverWindowInput = {
  date: string;
  startTime: string;
};

export type HandoverWindowRecord = {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  startMs: number;
  endMs: number;
};

export type HandoverScheduleProposal = {
  pointKind: HandoverPointKind;
  publicAndWellLit: boolean;
  frontGateOptIn: boolean;
  windows: HandoverWindowRecord[];
  proposedAtMs: number;
  proposedBy: string;
};

export type HandoverAdjustmentStatus = "pending" | "approved" | "declined";

export type HandoverAdjustmentRequest = {
  window: HandoverWindowRecord;
  requestedAtMs: number;
  requestedBy: string;
  status: HandoverAdjustmentStatus;
  reviewedAtMs: number | null;
  reviewedBy: string | null;
};

export type HandoverRescheduleStatus = "pending" | "approved" | "declined";

export type HandoverRescheduleRequest = {
  window: HandoverWindowRecord;
  previousWindow: HandoverWindowRecord;
  requestedAtMs: number;
  requestedBy: string;
  status: HandoverRescheduleStatus;
  reviewedAtMs: number | null;
  reviewedBy: string | null;
};

export type HandoverAgreedSchedule = {
  window: HandoverWindowRecord;
  agreedAtMs: number;
  agreedBy:
    | "buyer"
    | "seller_approved_adjustment"
    | "seller_approved_reschedule"
    | "buyer_accepted_repeat";
  buyerAgreedAtMs: number;
  sellerApprovedAtMs: number | null;
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatMinutesToClock(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${pad2(hours)}:${pad2(minutes)}`;
}

export function parseClockMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const parsed = Date.parse(`${trimmed}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return false;
  return new Date(parsed).toISOString().slice(0, 10) === trimmed;
}

export function formatWibDate(timestampMs: number): string {
  return new Date(timestampMs + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatWibDateTime(timestampMs: number): string {
  const shifted = new Date(timestampMs + WIB_OFFSET_MS);
  const date = shifted.toISOString().slice(0, 10);
  const time = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`;
  return `${date} · ${time} WIB`;
}

export function formatHandoverWindowLabel(
  window: Pick<HandoverWindowRecord, "date" | "startTime" | "endTime">,
): string {
  return `${window.date} · ${window.startTime}–${window.endTime} WIB`;
}

export function computeWindowEndTime(startTime: string): string | null {
  const startMinutes = parseClockMinutes(startTime);
  if (startMinutes === null) return null;
  const endMinutes = startMinutes + HANDOVER_WINDOW_DURATION_MINUTES;
  if (endMinutes > 24 * 60) return null;
  return formatMinutesToClock(endMinutes);
}

/**
 * Any 30-minute window that starts at or extends past 18:00 WIB requires
 * a public, well-lit Handover Point and is ineligible for a front gate.
 * Example: 17:30-18:00 finishes at 18:00 (pre-18:00); 18:00-18:30 through
 * 21:30-22:00 are evening windows from 18:00 WIB.
 */
export function windowRequiresWellLitPublicPoint(
  window: Pick<HandoverWindowRecord, "startTime" | "endTime">,
): boolean {
  const startMinutes = parseClockMinutes(window.startTime);
  if (startMinutes === null) return false;
  const endMinutes = startMinutes + HANDOVER_WINDOW_DURATION_MINUTES;
  return endMinutes > HANDOVER_EVENING_START_MINUTE;
}

export function parseHandoverWindow(
  input: unknown,
  checkoutMs: number,
  nowMs: number,
): { ok: true; window: HandoverWindowRecord } | { ok: false; message: string } {
  if (typeof input !== "object" || input === null) {
    return { ok: false, message: "Each handover window must include a date and start time." };
  }
  const raw = input as Record<string, unknown>;
  if (!isValidCalendarDate(raw.date)) {
    return { ok: false, message: "Choose a valid calendar date for every handover window." };
  }
  const date = raw.date.trim();

  const startMinutes = parseClockMinutes(raw.startTime);
  if (startMinutes === null) {
    return {
      ok: false,
      message: "Choose a valid 24-hour WIB start time (HH:MM) for every handover window.",
    };
  }

  const endMinutes = startMinutes + HANDOVER_WINDOW_DURATION_MINUTES;
  if (startMinutes < HANDOVER_DAY_START_MINUTE || endMinutes > HANDOVER_DAY_END_MINUTE) {
    return {
      ok: false,
      message:
        "Every 30-minute window must fit entirely within 07:00–22:00 WIB (latest start is 21:30 WIB).",
    };
  }

  const startTime = formatMinutesToClock(startMinutes);
  const endTime = formatMinutesToClock(endMinutes);
  const startMs = Date.parse(`${date}T${startTime}:00+07:00`);
  if (!Number.isFinite(startMs)) {
    return { ok: false, message: "Choose a valid WIB handover date and time." };
  }
  const endMs = startMs + HANDOVER_WINDOW_DURATION_MS;

  if (startMs <= nowMs) {
    return { ok: false, message: "Every handover window must start in the future." };
  }

  const completionDeadlineMs = checkoutMs + HANDOVER_COMPLETION_ALLOWANCE_MS;
  if (endMs > completionDeadlineMs) {
    return {
      ok: false,
      message:
        "Every 30-minute handover window must finish within the 7-day handover allowance from checkout.",
    };
  }

  return {
    ok: true,
    window: {
      id: `${date}_${startTime}`,
      date,
      startTime,
      endTime,
      startMs,
      endMs,
    },
  };
}

export function validateScheduleProposal(input: {
  checkoutMs: number;
  nowMs: number;
  buyerTier: MemberTier;
  pointKind: HandoverPointKind;
  publicAndWellLit: boolean;
  frontGateOptIn: boolean;
  windows: unknown;
}):
  | {
      ok: true;
      windows: HandoverWindowRecord[];
      requiresWellLitPublic: boolean;
    }
  | { ok: false; message: string } {
  const proposalDeadlineMs = input.checkoutMs + HANDOVER_PROPOSAL_DEADLINE_MS;
  if (input.nowMs > proposalDeadlineMs) {
    return {
      ok: false,
      message: "The 4-hour proposal deadline from checkout has passed.",
    };
  }

  if (!Array.isArray(input.windows)) {
    return {
      ok: false,
      message: `Propose at least ${HANDOVER_MIN_PROPOSED_WINDOWS} distinct future 30-minute WIB windows.`,
    };
  }
  if (input.windows.length < HANDOVER_MIN_PROPOSED_WINDOWS) {
    return {
      ok: false,
      message: `Propose at least ${HANDOVER_MIN_PROPOSED_WINDOWS} distinct future 30-minute WIB windows.`,
    };
  }
  if (input.windows.length > HANDOVER_MAX_PROPOSED_WINDOWS) {
    return {
      ok: false,
      message: `You can propose up to ${HANDOVER_MAX_PROPOSED_WINDOWS} handover windows at once.`,
    };
  }

  const parsedWindows: HandoverWindowRecord[] = [];
  const seenIds = new Set<string>();
  for (const rawWindow of input.windows) {
    const parsed = parseHandoverWindow(rawWindow, input.checkoutMs, input.nowMs);
    if (!parsed.ok) return parsed;
    if (seenIds.has(parsed.window.id)) {
      return {
        ok: false,
        message: "Each proposed 30-minute WIB window must be distinct. Remove duplicate slots.",
      };
    }
    seenIds.add(parsed.window.id);
    parsedWindows.push(parsed.window);
  }

  parsedWindows.sort((a, b) => a.startMs - b.startMs);

  const requiresWellLitPublic = parsedWindows.some(windowRequiresWellLitPublicPoint);

  if (input.pointKind === "front_gate") {
    if (!input.frontGateOptIn) {
      return {
        ok: false,
        message: "Front gate handover requires explicit opt-in for this transaction.",
      };
    }
    if (input.buyerTier !== "trusted") {
      return {
        ok: false,
        message: "Front gate handover is available only when the buyer is a Trusted Member.",
      };
    }
    if (requiresWellLitPublic) {
      return {
        ok: false,
        message:
          "Front gate handover is only allowed when all offered windows finish by 18:00 WIB. Choose a public, well-lit point for windows from 18:00 WIB.",
      };
    }
  } else if (requiresWellLitPublic && !input.publicAndWellLit) {
    return {
      ok: false,
      message:
        "Windows from 18:00 WIB require confirming a public, well-lit Handover Point.",
    };
  }

  return {
    ok: true,
    windows: parsedWindows,
    requiresWellLitPublic,
  };
}

export function validateBuyerAdjustmentWindow(input: {
  checkoutMs: number;
  nowMs: number;
  proposal: HandoverScheduleProposal;
  window: unknown;
}): { ok: true; window: HandoverWindowRecord } | { ok: false; message: string } {
  const agreementDeadlineMs = input.checkoutMs + HANDOVER_AGREEMENT_DEADLINE_MS;
  if (input.nowMs > agreementDeadlineMs) {
    return {
      ok: false,
      message: "The 24-hour agreement deadline from checkout has passed.",
    };
  }

  const parsed = parseHandoverWindow(input.window, input.checkoutMs, input.nowMs);
  if (!parsed.ok) return parsed;

  if (input.proposal.windows.some((offered) => offered.id === parsed.window.id)) {
    return {
      ok: false,
      message: "This window is already offered by the seller. Accept it directly instead.",
    };
  }

  const needsEveningPublic = windowRequiresWellLitPublicPoint(parsed.window);
  if (input.proposal.pointKind === "front_gate" && needsEveningPublic) {
    return {
      ok: false,
      message:
        "This front gate Handover Point is only eligible for windows finishing by 18:00 WIB.",
    };
  }
  if (needsEveningPublic && !input.proposal.publicAndWellLit) {
    return {
      ok: false,
      message:
        "Windows from 18:00 WIB require a public, well-lit Handover Point. Choose a pre-18:00 window or ask the seller in chat.",
    };
  }

  return { ok: true, window: parsed.window };
}

export function isWithinRescheduleCutoff(agreedStartMs: number, nowMs: number): boolean {
  return agreedStartMs - nowMs > HANDOVER_RESCHEDULE_CUTOFF_MS;
}

function validateReschedulePlaceAndTime(input: {
  window: HandoverWindowRecord;
  buyerTier: MemberTier;
  pointKind: HandoverPointKind;
  publicAndWellLit: boolean;
  frontGateOptIn: boolean;
}): { ok: true } | { ok: false; message: string } {
  const needsEveningPublic = windowRequiresWellLitPublicPoint(input.window);
  if (input.pointKind === "front_gate") {
    if (!input.frontGateOptIn || input.buyerTier !== "trusted") {
      return {
        ok: false,
        message: "This front gate Handover Point is not eligible for rescheduling.",
      };
    }
    if (needsEveningPublic) {
      return {
        ok: false,
        message:
          "Front gate handovers are only allowed for windows finishing by 18:00 WIB.",
      };
    }
  } else if (needsEveningPublic && !input.publicAndWellLit) {
    return {
      ok: false,
      message:
        "Windows from 18:00 WIB require a confirmed public, well-lit Handover Point.",
    };
  }
  return { ok: true };
}

export function validateHandoverRescheduleRequest(input: {
  checkoutMs: number;
  nowMs: number;
  currentWindow: HandoverWindowRecord;
  existingReschedule: HandoverRescheduleRequest | null;
  buyerTier: MemberTier;
  pointKind: HandoverPointKind;
  publicAndWellLit: boolean;
  frontGateOptIn: boolean;
  requestedWindow: unknown;
}):
  | { ok: true; idempotent: boolean; window: HandoverWindowRecord }
  | { ok: false; message: string } {
  const parsed = parseHandoverWindow(input.requestedWindow, input.checkoutMs, input.nowMs);
  if (!parsed.ok) return parsed;

  // Idempotent retry of the exact same pending submission cannot consume a second request.
  if (input.existingReschedule !== null) {
    if (
      input.existingReschedule.status === "pending" &&
      input.existingReschedule.window.id === parsed.window.id
    ) {
      return { ok: true, idempotent: true, window: input.existingReschedule.window };
    }
    return {
      ok: false,
      message: "Only one reschedule request is allowed per order.",
    };
  }

  if (!isWithinRescheduleCutoff(input.currentWindow.startMs, input.nowMs)) {
    return {
      ok: false,
      message:
        "Reschedule requests must be made strictly more than 12 hours before the agreed handover start.",
    };
  }

  if (parsed.window.id === input.currentWindow.id) {
    return {
      ok: false,
      message: "Choose a different 30-minute WIB window from the current agreed schedule.",
    };
  }

  const placeCheck = validateReschedulePlaceAndTime({
    window: parsed.window,
    buyerTier: input.buyerTier,
    pointKind: input.pointKind,
    publicAndWellLit: input.publicAndWellLit,
    frontGateOptIn: input.frontGateOptIn,
  });
  if (!placeCheck.ok) return placeCheck;

  return { ok: true, idempotent: false, window: parsed.window };
}

export function validateHandoverRescheduleApproval(input: {
  checkoutMs: number;
  nowMs: number;
  currentWindow: HandoverWindowRecord;
  requestedWindow: HandoverWindowRecord;
  buyerTier: MemberTier;
  pointKind: HandoverPointKind;
  publicAndWellLit: boolean;
  frontGateOptIn: boolean;
}): { ok: true; window: HandoverWindowRecord } | { ok: false; message: string } {
  if (input.nowMs >= input.currentWindow.startMs) {
    return {
      ok: false,
      message:
        "The original handover start time has already passed, so this reschedule request can no longer be approved.",
    };
  }

  const parsed = parseHandoverWindow(
    { date: input.requestedWindow.date, startTime: input.requestedWindow.startTime },
    input.checkoutMs,
    input.nowMs,
  );
  if (!parsed.ok) return parsed;

  const placeCheck = validateReschedulePlaceAndTime({
    window: parsed.window,
    buyerTier: input.buyerTier,
    pointKind: input.pointKind,
    publicAndWellLit: input.publicAndWellLit,
    frontGateOptIn: input.frontGateOptIn,
  });
  if (!placeCheck.ok) return placeCheck;

  return { ok: true, window: parsed.window };
}

export function getOrderHandoverDeadlines(checkoutMs: number) {
  return {
    proposalDeadlineMs: checkoutMs + HANDOVER_PROPOSAL_DEADLINE_MS,
    agreementDeadlineMs: checkoutMs + HANDOVER_AGREEMENT_DEADLINE_MS,
    completionDeadlineMs: checkoutMs + HANDOVER_COMPLETION_ALLOWANCE_MS,
  };
}

export function buildDefaultProposedWindows(
  nowMs: number,
  checkoutMs: number,
): HandoverWindowInput[] {
  const tomorrowDate = formatWibDate(nowMs + 24 * 60 * 60 * 1000);
  const candidateA = { date: tomorrowDate, startTime: "10:00" };
  const candidateB = { date: tomorrowDate, startTime: "15:00" };

  if (
    parseHandoverWindow(candidateA, checkoutMs, nowMs).ok &&
    parseHandoverWindow(candidateB, checkoutMs, nowMs).ok
  ) {
    return [candidateA, candidateB];
  }

  // Fallback: pick the earliest two valid future 30-min WIB slots within allowance.
  const results: HandoverWindowInput[] = [];
  for (let dayOffset = 0; dayOffset <= 7 && results.length < 2; dayOffset += 1) {
    const date = formatWibDate(nowMs + dayOffset * 24 * 60 * 60 * 1000);
    for (const startTime of HANDOVER_WINDOW_START_SLOTS) {
      if (parseHandoverWindow({ date, startTime }, checkoutMs, nowMs).ok) {
        results.push({ date, startTime });
        if (results.length >= 2) break;
      }
    }
  }
  return results.length >= 2 ? results : [candidateA, candidateB];
}
