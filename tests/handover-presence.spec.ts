import { expect, test } from "@playwright/test";
import {
  evaluateDemoPresenceHelperPreset,
  evaluateDevicePresenceReading,
  HANDOVER_MAX_USABLE_ACCURACY_METERS,
  HANDOVER_PRESENCE_RADIUS_METERS,
  isWithinAgreedHandoverWindow,
} from "../src/handover-presence";
import { offsetPoint } from "../src/map-points";

const POINT = { lat: -6.2, lng: 106.8456 };
const START_MS = Date.parse("2026-12-06T14:00:00+07:00");
const END_MS = START_MS + 30 * 60 * 1000;

test("device presence enforces 10 m radius, 25 m accuracy cap, denied permission, window bounds, and stores no raw coordinates", () => {
  expect(HANDOVER_PRESENCE_RADIUS_METERS).toBe(10);
  expect(HANDOVER_MAX_USABLE_ACCURACY_METERS).toBe(25);
  expect(isWithinAgreedHandoverWindow(START_MS, END_MS, START_MS)).toBe(true);
  expect(isWithinAgreedHandoverWindow(START_MS, END_MS, END_MS)).toBe(true);
  expect(isWithinAgreedHandoverWindow(START_MS, END_MS, START_MS - 1)).toBe(false);
  expect(isWithinAgreedHandoverWindow(START_MS, END_MS, END_MS + 1)).toBe(false);

  // Eligible at ~9.9 m with 25 m accuracy (inclusive boundary)
  const atBoundary = evaluateDevicePresenceReading({
    handoverPoint: POINT,
    devicePoint: offsetPoint(POINT, 90, 0.0099),
    accuracyM: 25,
    permissionDenied: false,
    windowStartMs: START_MS,
    windowEndMs: END_MS,
    nowMs: START_MS + 60_000,
  });
  expect(atBoundary.record.eligible).toBe(true);
  expect(atBoundary.record.result).toBe("eligible");
  expect(atBoundary.record.accuracyM).toBe(25);
  expect(Object.keys(atBoundary.record)).not.toContain("lat");
  expect(Object.keys(atBoundary.record)).not.toContain("lng");

  // Rejected just outside 10 m (10.5 m)
  const outside = evaluateDevicePresenceReading({
    handoverPoint: POINT,
    devicePoint: offsetPoint(POINT, 90, 0.0105),
    accuracyM: 8,
    permissionDenied: false,
    windowStartMs: START_MS,
    windowEndMs: END_MS,
    nowMs: START_MS + 60_000,
  });
  expect(outside.record.eligible).toBe(false);
  expect(outside.record.result).toBe("outside_radius");

  // Poor accuracy (> 25 m) prompts to step outdoors and retry
  const poorAccuracy = evaluateDevicePresenceReading({
    handoverPoint: POINT,
    devicePoint: POINT,
    accuracyM: 25.1,
    permissionDenied: false,
    windowStartMs: START_MS,
    windowEndMs: END_MS,
    nowMs: START_MS + 60_000,
  });
  expect(poorAccuracy.record.eligible).toBe(false);
  expect(poorAccuracy.record.result).toBe("poor_accuracy");
  expect(poorAccuracy.message).toMatch(/step outdoors/i);

  // Denied permission keeps confirmation unavailable
  const denied = evaluateDevicePresenceReading({
    handoverPoint: POINT,
    devicePoint: null,
    accuracyM: null,
    permissionDenied: true,
    windowStartMs: START_MS,
    windowEndMs: END_MS,
    nowMs: START_MS + 60_000,
  });
  expect(denied.record.eligible).toBe(false);
  expect(denied.record.result).toBe("permission_denied");

  // Demo helper presets obey window and accuracy/distance boundaries too
  expect(
    evaluateDemoPresenceHelperPreset({
      preset: "boundary_10m",
      windowStartMs: START_MS,
      windowEndMs: END_MS,
      nowMs: START_MS,
    }).record.eligible,
  ).toBe(true);
  expect(
    evaluateDemoPresenceHelperPreset({
      preset: "outside_11m",
      windowStartMs: START_MS,
      windowEndMs: END_MS,
      nowMs: START_MS,
    }).record.result,
  ).toBe("outside_radius");
  expect(
    evaluateDemoPresenceHelperPreset({
      preset: "eligible_5m",
      windowStartMs: START_MS,
      windowEndMs: END_MS,
      nowMs: END_MS + 1,
    }).record.result,
  ).toBe("outside_window");
});
