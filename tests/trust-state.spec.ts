import { expect, test } from "@playwright/test";
import {
  STRIKE_DURATION_MS,
  SUSPENSION_DURATION_MS,
  TRUSTED_MEMBER_PARTNER_TARGET,
  activateTrustBlocker,
  addReliabilityStrike,
  clearOverturnedPermanentTierBlock,
  clearReliabilityStrike,
  clearTrustBlocker,
  createInitialTrustState,
  formatMemberTierLabel,
  getCheckoutAllowance,
  getListingAllowance,
  getPrivateTierProgress,
  getPublicTrustSummary,
  getTradingAvailability,
  permanentlyBlockHigherTiers,
  projectPublicMemberProfile,
  recordSuccessfulHandover,
  setAccountRestricted,
  setIdentityVerified,
  type TrustState,
} from "../src/trust";

const startingAtMs = Date.UTC(2026, 6, 18, 3, 0);

function addSuccess(
  state: TrustState,
  partnerId: string,
  nowMs = startingAtMs,
): TrustState {
  return recordSuccessfulHandover(state, { partnerId, nowMs });
}

function stateWithDistinctSuccesses(
  count: number,
  identityVerified = true,
): TrustState {
  let state = createInitialTrustState({ identityVerified });
  for (let index = 1; index <= count; index += 1) {
    state = addSuccess(state, `partner-${index}`, startingAtMs + index);
  }
  return state;
}

test("unified Basic, Verified, and Trusted Member tiers enforce 1/3/5 purchase and 2/5/10 listing caps", () => {
  const basic = createInitialTrustState({ identityVerified: false });
  const verified = stateWithDistinctSuccesses(4, true);
  const trusted = addSuccess(verified, "partner-5", startingAtMs + 5);

  expect(formatMemberTierLabel("basic")).toBe("Basic Member");
  expect(formatMemberTierLabel("verified")).toBe("Verified Member");
  expect(formatMemberTierLabel("trusted")).toBe("Trusted Member");

  expect(getPrivateTierProgress(basic, startingAtMs + 10)).toMatchObject({
    tier: "basic",
    activePurchaseLimit: 1,
    activeListingLimit: 2,
    checkoutHoldLimit: 1,
    qualifyingProgress: { completed: 0, required: TRUSTED_MEMBER_PARTNER_TARGET },
  });
  expect(getPrivateTierProgress(verified, startingAtMs + 10)).toMatchObject({
    tier: "verified",
    activePurchaseLimit: 3,
    activeListingLimit: 5,
    checkoutHoldLimit: 1,
    qualifyingProgress: { completed: 4, required: TRUSTED_MEMBER_PARTNER_TARGET },
  });
  expect(getPrivateTierProgress(trusted, startingAtMs + 10)).toMatchObject({
    tier: "trusted",
    activePurchaseLimit: 5,
    activeListingLimit: 10,
    checkoutHoldLimit: 1,
    qualifyingProgress: { completed: 5, required: TRUSTED_MEMBER_PARTNER_TARGET },
  });
});

test("clean handovers while Basic Member count toward Trusted Member once verified, but unverified members never unlock Trusted", () => {
  const basicWithFivePartners = stateWithDistinctSuccesses(5, false);

  expect(getPublicTrustSummary(basicWithFivePartners, startingAtMs + 10)).toEqual({
    identityVerified: false,
    successfulHandoverCount: 5,
    differentPartnerCount: 5,
    tier: "basic",
  });
  expect(getPrivateTierProgress(basicWithFivePartners, startingAtMs + 10)).toMatchObject({
    tier: "basic",
    activePurchaseLimit: 1,
    activeListingLimit: 2,
    qualifyingProgress: { completed: 5, required: 5 },
  });

  const nowVerified = setIdentityVerified(basicWithFivePartners, true);
  expect(getPublicTrustSummary(nowVerified, startingAtMs + 11)).toEqual({
    identityVerified: true,
    successfulHandoverCount: 5,
    differentPartnerCount: 5,
    tier: "trusted",
  });
  expect(getPrivateTierProgress(nowVerified, startingAtMs + 11)).toMatchObject({
    tier: "trusted",
    activePurchaseLimit: 5,
    activeListingLimit: 10,
  });
});

test("repeat successes increase handover history without adding different-partner progress", () => {
  let state = createInitialTrustState({ identityVerified: true });
  state = addSuccess(state, "partner-a");
  state = addSuccess(state, "partner-a", startingAtMs + 1);
  state = addSuccess(state, "partner-b", startingAtMs + 2);

  expect(getPublicTrustSummary(state, startingAtMs + 3)).toEqual({
    identityVerified: true,
    successfulHandoverCount: 3,
    differentPartnerCount: 2,
    tier: "verified",
  });
  expect(
    getPrivateTierProgress(state, startingAtMs + 3).qualifyingProgress,
  ).toEqual({ completed: 2, required: 5 });
});

test("public Trust Summary and public member projection expose only permitted fields", () => {
  let state = stateWithDistinctSuccesses(5);
  state = activateTrustBlocker(state, {
    kind: "active-dispute",
    reason: "Private simulated mismatch details",
    appealPath: "Open the private dispute review",
  });

  const summary = getPublicTrustSummary(state, startingAtMs + 20);
  expect(Object.keys(summary).sort()).toEqual([
    "differentPartnerCount",
    "identityVerified",
    "successfulHandoverCount",
    "tier",
  ]);
  expect(summary.tier).toBe("verified");
  expect(JSON.stringify(summary)).not.toContain("dispute");
  expect(JSON.stringify(summary)).not.toContain("mismatch");
  expect(JSON.stringify(summary)).not.toContain("appeal");

  const projected = projectPublicMemberProfile({
    memberId: "member-123",
    publicFirstName: "Rani",
    publicLastInitial: "W",
    profilePicturePath: "member-123/avatar.webp",
    identityVerified: true,
    successfulHandoverCount: 5,
    differentPartnerCount: 5,
    memberTier: "verified",
    restricted: true,
    email: "rani@example.com",
    isAdmin: true,
    strikeReason: "No-show",
    homeAnchor: { lat: -6.91, lng: 107.61 },
  } as Parameters<typeof projectPublicMemberProfile>[0]);

  expect(projected).toEqual({
    memberId: "member-123",
    publicFirstName: "Rani",
    publicLastInitial: "W",
    profilePicturePath: "member-123/avatar.webp",
    identityVerified: true,
    successfulHandoverCount: 5,
    differentPartnerCount: 5,
    memberTier: "verified",
    available: false,
  });
  expect(Object.keys(projected!).sort()).toEqual([
    "available",
    "differentPartnerCount",
    "identityVerified",
    "memberId",
    "memberTier",
    "profilePicturePath",
    "publicFirstName",
    "publicLastInitial",
    "successfulHandoverCount",
  ]);
  const serialized = JSON.stringify(projected);
  expect(serialized).not.toContain("rani@example.com");
  expect(serialized).not.toContain("isAdmin");
  expect(serialized).not.toContain("No-show");
  expect(serialized).not.toContain("homeAnchor");
});

test("Member Tier Reset drops Trusted back to Verified (never Basic) and allows re-earning from zero", () => {
  const trusted = stateWithDistinctSuccesses(5);
  const reset = activateTrustBlocker(trusted, {
    kind: "payment-reversal",
    reason: "Private simulated reversal",
    appealPath: "Review the payment case",
  });

  expect(getPublicTrustSummary(reset, startingAtMs + 20)).toEqual({
    identityVerified: true,
    successfulHandoverCount: 5,
    differentPartnerCount: 5,
    tier: "verified",
  });
  expect(getPrivateTierProgress(reset, startingAtMs + 20)).toMatchObject({
    tier: "verified",
    activePurchaseLimit: 3,
    activeListingLimit: 5,
    qualifyingProgress: { completed: 0, required: 5 },
    blockers: [
      {
        kind: "payment-reversal",
        reason: "Private simulated reversal",
      },
    ],
    appealPath: "Review the payment case",
  });

  const ignoredDuringBlock = addSuccess(reset, "partner-6", startingAtMs + 21);
  const cleared = clearTrustBlocker(ignoredDuringBlock, "payment-reversal");
  expect(
    getPrivateTierProgress(cleared, startingAtMs + 22).qualifyingProgress,
  ).toEqual({ completed: 0, required: 5 });

  let reEarned = cleared;
  for (let index = 1; index <= 5; index += 1) {
    reEarned = addSuccess(reEarned, `partner-${index}`, startingAtMs + 22 + index);
  }
  expect(getPrivateTierProgress(reEarned, startingAtMs + 30).tier).toBe("trusted");
  expect(getPublicTrustSummary(reEarned, startingAtMs + 30)).toMatchObject({
    successfulHandoverCount: 11,
    differentPartnerCount: 6,
  });
});

test("checkout and listing allowances enforce tier caps, checkout hold, suspension, and account restriction", () => {
  const basic = createInitialTrustState({ identityVerified: false });
  expect(
    getCheckoutAllowance(basic, {
      nowMs: startingAtMs,
      activeCommitmentCount: 1,
      hasActiveCheckoutHold: false,
    }),
  ).toEqual({
    allowed: false,
    activePurchaseLimit: 1,
    checkoutHoldLimit: 1,
    reason: "purchase-capacity-reached",
  });
  expect(
    getListingAllowance(basic, {
      nowMs: startingAtMs,
      activeListingCount: 2,
      sellerActivated: true,
    }),
  ).toEqual({
    allowed: false,
    activeListingLimit: 2,
    reason: "listing-capacity-reached",
  });

  const trusted = stateWithDistinctSuccesses(5);
  expect(
    getCheckoutAllowance(trusted, {
      nowMs: startingAtMs + 10,
      activeCommitmentCount: 4,
      hasActiveCheckoutHold: false,
    }),
  ).toEqual({ allowed: true, activePurchaseLimit: 5, checkoutHoldLimit: 1 });
  expect(
    getListingAllowance(trusted, {
      nowMs: startingAtMs + 10,
      activeListingCount: 9,
      sellerActivated: true,
    }),
  ).toEqual({ allowed: true, activeListingLimit: 10 });

  const reset = activateTrustBlocker(trusted, {
    kind: "confirmed-safety-finding",
    reason: "Private simulated finding",
    appealPath: "Submit a Safety Appeal",
  });
  expect(
    getCheckoutAllowance(reset, {
      nowMs: startingAtMs + 11,
      activeCommitmentCount: 3,
      hasActiveCheckoutHold: false,
    }),
  ).toEqual({
    allowed: false,
    activePurchaseLimit: 3,
    checkoutHoldLimit: 1,
    reason: "purchase-capacity-reached",
  });
  expect(
    getListingAllowance(reset, {
      nowMs: startingAtMs + 11,
      activeListingCount: 5,
      sellerActivated: true,
    }),
  ).toEqual({
    allowed: false,
    activeListingLimit: 5,
    reason: "listing-capacity-reached",
  });

  expect(
    getCheckoutAllowance(trusted, {
      nowMs: startingAtMs + 11,
      activeCommitmentCount: 0,
      hasActiveCheckoutHold: true,
    }).reason,
  ).toBe("checkout-hold-active");

  const restricted = setAccountRestricted(trusted, true);
  expect(getTradingAvailability(restricted, startingAtMs + 12)).toEqual({
    canBuy: false,
    canSell: false,
    reliabilityWarning: false,
    suspendedUntilMs: null,
    restricted: true,
  });
  expect(
    getCheckoutAllowance(restricted, {
      nowMs: startingAtMs + 12,
      activeCommitmentCount: 0,
      hasActiveCheckoutHold: false,
    }).reason,
  ).toBe("account-restricted");
  expect(
    getListingAllowance(restricted, {
      nowMs: startingAtMs + 12,
      activeListingCount: 0,
      sellerActivated: true,
    }).reason,
  ).toBe("account-restricted");
});

test("a first active strike drops Trusted to Verified and warns for 30 days; a second overlapping strike suspends for 7 days", () => {
  const firstIssuedAtMs = startingAtMs;
  const secondIssuedAtMs = startingAtMs + 24 * 60 * 60 * 1000;
  const first = addReliabilityStrike(stateWithDistinctSuccesses(5), {
    id: "strike-1",
    reason: "Private simulated no-show",
    issuedAtMs: firstIssuedAtMs,
  });

  expect(getTradingAvailability(first, firstIssuedAtMs)).toEqual({
    canBuy: true,
    canSell: true,
    reliabilityWarning: true,
    suspendedUntilMs: null,
    restricted: false,
  });
  expect(getPrivateTierProgress(first, firstIssuedAtMs)).toMatchObject({
    tier: "verified",
    activePurchaseLimit: 3,
    activeListingLimit: 5,
    strikeExpiresAtMs: firstIssuedAtMs + 30 * 24 * 60 * 60 * 1000,
    qualifyingProgress: { completed: 0, required: 5 },
  });

  const second = addReliabilityStrike(first, {
    id: "strike-2",
    reason: "Private simulated late cancellation",
    issuedAtMs: secondIssuedAtMs,
  });
  const oneMillisecondBeforeRestore =
    secondIssuedAtMs + 7 * 24 * 60 * 60 * 1000 - 1;
  expect(
    getCheckoutAllowance(second, {
      nowMs: oneMillisecondBeforeRestore,
      activeCommitmentCount: 0,
      hasActiveCheckoutHold: false,
    }).reason,
  ).toBe("account-suspended");
  expect(getTradingAvailability(second, oneMillisecondBeforeRestore)).toEqual({
    canBuy: false,
    canSell: false,
    reliabilityWarning: true,
    suspendedUntilMs: secondIssuedAtMs + SUSPENSION_DURATION_MS,
    restricted: false,
  });
  expect(
    getTradingAvailability(
      second,
      secondIssuedAtMs + 7 * 24 * 60 * 60 * 1000,
    ),
  ).toEqual({
    canBuy: true,
    canSell: true,
    reliabilityWarning: true,
    suspendedUntilMs: null,
    restricted: false,
  });

  expect(
    getPrivateTierProgress(
      first,
      firstIssuedAtMs + 30 * 24 * 60 * 60 * 1000 - 1,
    ).tier,
  ).toBe("verified");
  expect(
    getPrivateTierProgress(first, firstIssuedAtMs + STRIKE_DURATION_MS),
  ).toMatchObject({
    tier: "verified",
    strikeExpiresAtMs: null,
    blockers: [],
    qualifyingProgress: { completed: 0, required: 5 },
  });
});

test("a non-overlapping second strike warns without suspending", () => {
  const first = addReliabilityStrike(createInitialTrustState({ identityVerified: true }), {
    id: "strike-old",
    reason: "Private simulated old reason",
    issuedAtMs: startingAtMs,
  });
  const secondIssuedAtMs = startingAtMs + STRIKE_DURATION_MS;
  const second = addReliabilityStrike(first, {
    id: "strike-new",
    reason: "Private simulated new reason",
    issuedAtMs: secondIssuedAtMs,
  });

  expect(getTradingAvailability(second, secondIssuedAtMs)).toEqual({
    canBuy: true,
    canSell: true,
    reliabilityWarning: true,
    suspendedUntilMs: null,
    restricted: false,
  });
});

test("a cleared ordinary strike leaves progress at zero and permits re-earning Trusted Member", () => {
  const earned = stateWithDistinctSuccesses(5);
  const struck = addReliabilityStrike(earned, {
    id: "strike-cleared",
    reason: "Private simulated ordinary issue",
    issuedAtMs: startingAtMs + 10,
  });
  const clearedAtMs = startingAtMs + 20;
  const cleared = clearReliabilityStrike(
    struck,
    "strike-cleared",
    clearedAtMs,
  );

  expect(getPrivateTierProgress(cleared, clearedAtMs)).toMatchObject({
    tier: "verified",
    qualifyingProgress: { completed: 0, required: 5 },
    blockers: [],
    strikeExpiresAtMs: null,
  });
  expect(getTradingAvailability(cleared, clearedAtMs)).toEqual({
    canBuy: true,
    canSell: true,
    reliabilityWarning: false,
    suspendedUntilMs: null,
    restricted: false,
  });

  let reEarned = cleared;
  for (let index = 1; index <= 5; index += 1) {
    reEarned = addSuccess(reEarned, `partner-${index}`, clearedAtMs + index);
  }
  expect(getPrivateTierProgress(reEarned, clearedAtMs + 10).tier).toBe("trusted");
  expect(reEarned.strikes[0].clearedAtMs).toBe(clearedAtMs);
});

test("confirmed serious misconduct can permanently block Trusted status with a private appeal path", () => {
  const blocked = permanentlyBlockHigherTiers(stateWithDistinctSuccesses(5), {
    kind: "serious-payment-abuse",
    reason: "Private confirmed simulated abuse finding",
    appealPath: "Appeal the confirmed payment finding",
  });
  let afterMoreSuccess = blocked;
  for (let index = 6; index <= 10; index += 1) {
    afterMoreSuccess = addSuccess(afterMoreSuccess, `partner-${index}`, startingAtMs + 30 + index);
  }

  expect(getPrivateTierProgress(afterMoreSuccess, startingAtMs + 50)).toMatchObject({
    tier: "verified",
    activePurchaseLimit: 3,
    activeListingLimit: 5,
    qualifyingProgress: { completed: 0, required: 5 },
    blockers: [{ kind: "serious-payment-abuse" }],
    appealPath: "Appeal the confirmed payment finding",
  });
  expect(JSON.stringify(getPublicTrustSummary(afterMoreSuccess, startingAtMs + 50))).not.toContain(
    "payment",
  );
});

test("an overturned appeal removes a permanent Trusted block and permits re-earning", () => {
  const blocked = permanentlyBlockHigherTiers(stateWithDistinctSuccesses(5), {
    kind: "serious-safety-misconduct",
    reason: "Private confirmed simulated safety finding",
    appealPath: "Submit a Safety Appeal",
  });
  const cleared = clearOverturnedPermanentTierBlock(blocked);

  expect(getPrivateTierProgress(cleared, startingAtMs + 40)).toMatchObject({
    tier: "verified",
    qualifyingProgress: { completed: 0, required: 5 },
    blockers: [],
    appealPath: null,
  });

  let reEarned = cleared;
  for (let index = 1; index <= 5; index += 1) {
    reEarned = addSuccess(reEarned, `partner-${index}`, startingAtMs + 40 + index);
  }
  expect(getPrivateTierProgress(reEarned, startingAtMs + 50).tier).toBe("trusted");
});

test("state updates leave prior state and nested collections unchanged", () => {
  const initial = createInitialTrustState({ identityVerified: true });
  const updated = addSuccess(initial, "partner-1");

  expect(initial).not.toBe(updated);
  expect(initial.successfulHandoverCount).toBe(0);
  expect(initial.successfulPartnerIds).toEqual([]);
  expect(updated.successfulPartnerIds).toEqual(["partner-1"]);
  expect(Object.isFrozen(updated)).toBe(true);
  expect(Object.isFrozen(updated.successfulPartnerIds)).toBe(true);
});
