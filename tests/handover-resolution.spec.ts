import { expect, test } from "@playwright/test";
import {
  canOpenIncompleteMeetingDispute,
  canProposeRepeatMeeting,
  evaluateNoShowReport,
  HANDOVER_NO_SHOW_GRACE_MS,
  hasSingleUnmatchedDeclaration,
  isPastNoShowGracePeriod,
} from "../src/handover-resolution";

const MIN = 60 * 1000;
const START_MS = Date.parse("2026-12-07T10:00:00+07:00");
const END_MS = START_MS + 30 * MIN;

test("no-show requires full 15-minute grace period, present reporter, and absent counterpart", () => {
  expect(HANDOVER_NO_SHOW_GRACE_MS).toBe(15 * MIN);
  expect(isPastNoShowGracePeriod(START_MS, START_MS + 15 * MIN)).toBe(false);
  expect(isPastNoShowGracePeriod(START_MS, START_MS + 15 * MIN + 1)).toBe(true);

  // Exact 15 minutes is rejected
  expect(
    evaluateNoShowReport({
      status: "handover_scheduled",
      escrowStatus: "held",
      safetyHoldActive: false,
      actorRole: "seller",
      windowStartMs: START_MS,
      buyerPresent: false,
      sellerPresent: true,
      nowMs: START_MS + 15 * MIN,
    }).ok,
  ).toBe(false);

  // +1 ms after 15 minutes: present seller reports buyer no-show -> buyer strike, relist eligible
  expect(
    evaluateNoShowReport({
      status: "handover_scheduled",
      escrowStatus: "held",
      safetyHoldActive: false,
      actorRole: "seller",
      windowStartMs: START_MS,
      buyerPresent: false,
      sellerPresent: true,
      nowMs: START_MS + 15 * MIN + 1,
    }),
  ).toMatchObject({
    ok: true,
    reason: "buyer_no_show",
    absentParty: "buyer",
    strikeParty: "buyer",
    forcePauseListing: false,
  });

  // +1 ms after 15 minutes: present buyer reports seller no-show -> seller strike, listing paused
  expect(
    evaluateNoShowReport({
      status: "handover_scheduled",
      escrowStatus: "held",
      safetyHoldActive: false,
      actorRole: "buyer",
      windowStartMs: START_MS,
      buyerPresent: true,
      sellerPresent: false,
      nowMs: START_MS + 15 * MIN + 1,
    }),
  ).toMatchObject({
    ok: true,
    reason: "seller_no_show",
    absentParty: "seller",
    strikeParty: "seller",
    forcePauseListing: true,
  });

  // Absent reporter cannot report counterpart no-show
  expect(
    evaluateNoShowReport({
      status: "handover_scheduled",
      escrowStatus: "held",
      safetyHoldActive: false,
      actorRole: "buyer",
      windowStartMs: START_MS,
      buyerPresent: false,
      sellerPresent: false,
      nowMs: START_MS + 20 * MIN,
    }).ok,
  ).toBe(false);

  // Both present -> missing declaration alone is insufficient for a no-show
  const bothPresent = evaluateNoShowReport({
    status: "handover_scheduled",
    escrowStatus: "held",
    safetyHoldActive: false,
    actorRole: "buyer",
    windowStartMs: START_MS,
    buyerPresent: true,
    sellerPresent: true,
    nowMs: START_MS + 20 * MIN,
  });
  expect(bothPresent.ok).toBe(false);
  if (!bothPresent.ok) {
    expect(bothPresent.message).toMatch(/insufficient for a no-show/i);
  }
});

test("incomplete meeting allows at most one repeat (never a second) and allows either party to open a dispute", () => {
  expect(hasSingleUnmatchedDeclaration(START_MS + 5 * MIN, null)).toBe(true);
  expect(hasSingleUnmatchedDeclaration(null, START_MS + 5 * MIN)).toBe(true);
  expect(hasSingleUnmatchedDeclaration(null, null)).toBe(false);
  expect(hasSingleUnmatchedDeclaration(START_MS + 5 * MIN, START_MS + 6 * MIN)).toBe(false);

  // Meeting #1 ended with 1 declaration -> repeat allowed!
  expect(
    canProposeRepeatMeeting({
      status: "handover_scheduled",
      escrowStatus: "held",
      safetyHoldActive: false,
      meetingNumber: 1,
      meetingClosedAtMs: null,
      windowEndMs: END_MS,
      buyerConfirmedAtMs: START_MS + 5 * MIN,
      sellerConfirmedAtMs: null,
      repeatProposalStatus: null,
      nowMs: END_MS + 1,
    }),
  ).toBe(true);

  // Meeting #2 ended with 1 declaration -> NEVER grants a second repeat!
  expect(
    canProposeRepeatMeeting({
      status: "handover_scheduled",
      escrowStatus: "held",
      safetyHoldActive: false,
      meetingNumber: 2,
      meetingClosedAtMs: END_MS + 1,
      windowEndMs: END_MS,
      buyerConfirmedAtMs: START_MS + 5 * MIN,
      sellerConfirmedAtMs: null,
      repeatProposalStatus: null,
      nowMs: END_MS + 5 * MIN,
    }),
  ).toBe(false);

  // Active dispute remains available when evidence exists
  expect(
    canOpenIncompleteMeetingDispute({
      status: "handover_scheduled",
      escrowStatus: "held",
      safetyHoldActive: false,
      evidenceCount: 1,
      buyerConfirmedAtMs: null,
      sellerConfirmedAtMs: null,
    }),
  ).toBe(true);
});
