export const STRIKE_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
export const SUSPENSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
export const TRUSTED_MEMBER_PARTNER_TARGET = 5 as const;

export type MemberTier = "basic" | "verified" | "trusted";
export type MemberTierLabel =
  | "Basic Member"
  | "Verified Member"
  | "Trusted Member";

export const MEMBER_TIER_LIMITS = {
  basic: {
    activePurchases: 1,
    activeListings: 2,
    label: "Basic Member",
  },
  verified: {
    activePurchases: 3,
    activeListings: 5,
    label: "Verified Member",
  },
  trusted: {
    activePurchases: 5,
    activeListings: 10,
    label: "Trusted Member",
  },
} as const satisfies Record<
  MemberTier,
  {
    activePurchases: 1 | 3 | 5;
    activeListings: 2 | 5 | 10;
    label: MemberTierLabel;
  }
>;

export function normalizeMemberTier(value: unknown): MemberTier {
  if (value === "verified" || value === "trusted") return value;
  return "basic";
}

export function formatMemberTierLabel(tier: MemberTier): MemberTierLabel {
  return MEMBER_TIER_LIMITS[tier].label;
}

export function deriveMemberTier(
  input: Readonly<{
    identityVerified: boolean;
    qualifyingPartnerCount: number;
    hasBlocker?: boolean;
  }>,
): MemberTier {
  if (!input.identityVerified) return "basic";
  if (input.hasBlocker) return "verified";
  if (input.qualifyingPartnerCount >= TRUSTED_MEMBER_PARTNER_TARGET) {
    return "trusted";
  }
  return "verified";
}

export type TrustBlockerKind =
  | "active-dispute"
  | "payment-reversal"
  | "confirmed-safety-finding";

export type PermanentTierBlockKind =
  | "serious-fraud"
  | "serious-payment-abuse"
  | "serious-safety-misconduct";

export type TrustBlocker = Readonly<{
  kind: TrustBlockerKind;
  reason: string;
  appealPath: string | null;
}>;

export type ReliabilityStrike = Readonly<{
  id: string;
  reason: string;
  issuedAtMs: number;
  expiresAtMs: number;
  clearedAtMs: number | null;
}>;

export type PermanentTierBlock = Readonly<{
  kind: PermanentTierBlockKind;
  reason: string;
  appealPath: string;
}>;

export type TrustState = Readonly<{
  identityVerified: boolean;
  restricted: boolean;
  successfulHandoverCount: number;
  successfulPartnerIds: readonly string[];
  qualifyingPartnerIds: readonly string[];
  blockers: readonly TrustBlocker[];
  strikes: readonly ReliabilityStrike[];
  suspendedUntilMs: number | null;
  permanentTierBlock: PermanentTierBlock | null;
}>;

export type PublicTrustSummary = Readonly<{
  identityVerified: boolean;
  successfulHandoverCount: number;
  differentPartnerCount: number;
  tier: MemberTier;
}>;

export type PublicMemberProjectionInput = Readonly<{
  memberId: string;
  publicFirstName: string | null;
  publicLastInitial: string | null;
  profilePicturePath: string | null;
  identityVerified: boolean;
  successfulHandoverCount: number;
  differentPartnerCount: number;
  memberTier: MemberTier;
  restricted: boolean;
}>;

export type PublicMemberProfile = Readonly<{
  memberId: string;
  publicFirstName: string;
  publicLastInitial: string | null;
  profilePicturePath: string | null;
  identityVerified: boolean;
  successfulHandoverCount: number;
  differentPartnerCount: number;
  memberTier: MemberTier;
  available: boolean;
}>;

export function projectPublicMemberProfile(
  input: PublicMemberProjectionInput,
): PublicMemberProfile | null {
  if (!input.publicFirstName) return null;
  return Object.freeze({
    memberId: input.memberId,
    publicFirstName: input.publicFirstName,
    publicLastInitial: input.publicLastInitial,
    profilePicturePath: input.profilePicturePath,
    identityVerified: Boolean(input.identityVerified),
    successfulHandoverCount: input.successfulHandoverCount,
    differentPartnerCount: input.differentPartnerCount,
    memberTier: input.identityVerified ? normalizeMemberTier(input.memberTier) : "basic",
    available: !input.restricted,
  });
}

export type PrivateTierBlocker = Readonly<{
  kind: TrustBlockerKind | PermanentTierBlockKind | "active-strike";
  reason: string;
  expiresAtMs?: number;
}>;

export type PrivateTierProgress = Readonly<{
  tier: MemberTier;
  activePurchaseLimit: 1 | 3 | 5;
  activeListingLimit: 2 | 5 | 10;
  checkoutHoldLimit: 1;
  qualifyingProgress: Readonly<{
    completed: number;
    required: typeof TRUSTED_MEMBER_PARTNER_TARGET;
  }>;
  blockers: readonly PrivateTierBlocker[];
  strikeExpiresAtMs: number | null;
  appealPath: string | null;
}>;

export type TradingAvailability = Readonly<{
  canBuy: boolean;
  canSell: boolean;
  reliabilityWarning: boolean;
  suspendedUntilMs: number | null;
  restricted: boolean;
}>;

export type CheckoutAllowance = Readonly<{
  allowed: boolean;
  activePurchaseLimit: 1 | 3 | 5;
  checkoutHoldLimit: 1;
  reason?:
    | "account-restricted"
    | "account-suspended"
    | "purchase-capacity-reached"
    | "checkout-hold-active";
}>;

export type ListingAllowance = Readonly<{
  allowed: boolean;
  activeListingLimit: 2 | 5 | 10;
  reason?:
    | "account-restricted"
    | "account-suspended"
    | "seller-not-activated"
    | "listing-capacity-reached";
}>;

function freezeState(state: TrustState): TrustState {
  return Object.freeze({
    ...state,
    successfulPartnerIds: Object.freeze([...state.successfulPartnerIds]),
    qualifyingPartnerIds: Object.freeze([...state.qualifyingPartnerIds]),
    blockers: Object.freeze([...state.blockers]),
    strikes: Object.freeze([...state.strikes]),
  });
}

export function createInitialTrustState(
  input: Readonly<{
    identityVerified?: boolean;
    restricted?: boolean;
    successfulPartnerIds?: readonly string[];
  }> = {},
): TrustState {
  const successfulPartnerIds = input.successfulPartnerIds ?? [];
  const differentPartnerIds = [...new Set(successfulPartnerIds)];
  return freezeState({
    identityVerified: input.identityVerified ?? false,
    restricted: input.restricted ?? false,
    successfulHandoverCount: successfulPartnerIds.length,
    successfulPartnerIds: differentPartnerIds,
    qualifyingPartnerIds: differentPartnerIds,
    blockers: [],
    strikes: [],
    suspendedUntilMs: null,
    permanentTierBlock: null,
  });
}

export function setIdentityVerified(
  state: TrustState,
  identityVerified: boolean,
): TrustState {
  if (state.identityVerified === identityVerified) return state;
  return freezeState({ ...state, identityVerified });
}

export function setAccountRestricted(
  state: TrustState,
  restricted: boolean,
): TrustState {
  if (state.restricted === restricted) return state;
  return freezeState({ ...state, restricted });
}

function activeStrikes(
  state: TrustState,
  nowMs: number,
): readonly ReliabilityStrike[] {
  return state.strikes.filter((strike) => strike.expiresAtMs > nowMs);
}

function hasTierBlocker(state: TrustState, nowMs: number): boolean {
  return (
    state.blockers.length > 0 ||
    state.permanentTierBlock !== null ||
    activeStrikes(state, nowMs).length > 0
  );
}

function tierAt(state: TrustState, nowMs: number): MemberTier {
  return deriveMemberTier({
    identityVerified: state.identityVerified,
    qualifyingPartnerCount: state.qualifyingPartnerIds.length,
    hasBlocker: hasTierBlocker(state, nowMs),
  });
}

export function recordSuccessfulHandover(
  state: TrustState,
  input: Readonly<{ partnerId: string; nowMs: number }>,
): TrustState {
  const isDifferentPartner = !state.successfulPartnerIds.includes(input.partnerId);
  const qualifies =
    !hasTierBlocker(state, input.nowMs) &&
    !state.qualifyingPartnerIds.includes(input.partnerId);

  return freezeState({
    ...state,
    successfulHandoverCount: state.successfulHandoverCount + 1,
    successfulPartnerIds: isDifferentPartner
      ? [...state.successfulPartnerIds, input.partnerId]
      : state.successfulPartnerIds,
    qualifyingPartnerIds: qualifies
      ? [...state.qualifyingPartnerIds, input.partnerId]
      : state.qualifyingPartnerIds,
  });
}

export function activateTrustBlocker(
  state: TrustState,
  input: Readonly<{
    kind: TrustBlockerKind;
    reason: string;
    appealPath?: string;
  }>,
): TrustState {
  const blocker = Object.freeze({
    kind: input.kind,
    reason: input.reason,
    appealPath: input.appealPath ?? null,
  });
  return freezeState({
    ...state,
    qualifyingPartnerIds: [],
    blockers: [
      ...state.blockers.filter((candidate) => candidate.kind !== input.kind),
      blocker,
    ],
  });
}

export function clearTrustBlocker(
  state: TrustState,
  kind: TrustBlockerKind,
): TrustState {
  const blockers = state.blockers.filter((blocker) => blocker.kind !== kind);
  return blockers.length === state.blockers.length
    ? state
    : freezeState({ ...state, blockers });
}

export function addReliabilityStrike(
  state: TrustState,
  input: Readonly<{ id: string; reason: string; issuedAtMs: number }>,
): TrustState {
  if (state.strikes.some((strike) => strike.id === input.id)) return state;

  const overlapsAnotherStrike = activeStrikes(state, input.issuedAtMs).length > 0;
  const newSuspensionEnd = overlapsAnotherStrike
    ? input.issuedAtMs + SUSPENSION_DURATION_MS
    : null;
  const suspendedUntilMs = newSuspensionEnd
    ? Math.max(state.suspendedUntilMs ?? 0, newSuspensionEnd)
    : state.suspendedUntilMs;

  return freezeState({
    ...state,
    qualifyingPartnerIds: [],
    strikes: [
      ...state.strikes,
      Object.freeze({
        ...input,
        expiresAtMs: input.issuedAtMs + STRIKE_DURATION_MS,
        clearedAtMs: null,
      }),
    ],
    suspendedUntilMs,
  });
}

export function clearReliabilityStrike(
  state: TrustState,
  strikeId: string,
  clearedAtMs: number,
): TrustState {
  const strike = state.strikes.find(
    (candidate) => candidate.id === strikeId && candidate.clearedAtMs === null,
  );
  if (!strike) return state;
  return freezeState({
    ...state,
    strikes: state.strikes.map((candidate) =>
      candidate === strike
        ? Object.freeze({
            ...candidate,
            clearedAtMs,
            expiresAtMs: Math.min(candidate.expiresAtMs, clearedAtMs),
          })
        : candidate,
    ),
  });
}

export function permanentlyBlockHigherTiers(
  state: TrustState,
  input: Readonly<{
    kind: PermanentTierBlockKind;
    reason: string;
    appealPath: string;
  }>,
): TrustState {
  return freezeState({
    ...state,
    qualifyingPartnerIds: [],
    permanentTierBlock: Object.freeze({ ...input }),
  });
}

export function clearOverturnedPermanentTierBlock(
  state: TrustState,
): TrustState {
  if (!state.permanentTierBlock) return state;
  return freezeState({ ...state, permanentTierBlock: null });
}

export function getPublicTrustSummary(
  state: TrustState,
  nowMs: number,
): PublicTrustSummary {
  return Object.freeze({
    identityVerified: state.identityVerified,
    successfulHandoverCount: state.successfulHandoverCount,
    differentPartnerCount: state.successfulPartnerIds.length,
    tier: tierAt(state, nowMs),
  });
}

export function getPrivateTierProgress(
  state: TrustState,
  nowMs: number,
): PrivateTierProgress {
  const strikes = activeStrikes(state, nowMs);
  const tier = tierAt(state, nowMs);
  const limits = MEMBER_TIER_LIMITS[tier];
  const completed = Math.min(
    state.qualifyingPartnerIds.length,
    TRUSTED_MEMBER_PARTNER_TARGET,
  );
  const blockers: PrivateTierBlocker[] = [
    ...state.blockers.map((blocker) =>
      Object.freeze({ kind: blocker.kind, reason: blocker.reason }),
    ),
    ...strikes.map((strike) =>
      Object.freeze({
        kind: "active-strike" as const,
        reason: strike.reason,
        expiresAtMs: strike.expiresAtMs,
      }),
    ),
    ...(state.permanentTierBlock
      ? [
          Object.freeze({
            kind: state.permanentTierBlock.kind,
            reason: state.permanentTierBlock.reason,
          }),
        ]
      : []),
  ];
  const strikeExpiresAtMs = strikes.reduce<number | null>(
    (latest, strike) => Math.max(latest ?? 0, strike.expiresAtMs),
    null,
  );
  const appealPath =
    state.permanentTierBlock?.appealPath ??
    state.blockers.find((blocker) => blocker.appealPath)?.appealPath ??
    null;

  return Object.freeze({
    tier,
    activePurchaseLimit: limits.activePurchases,
    activeListingLimit: limits.activeListings,
    checkoutHoldLimit: 1 as const,
    qualifyingProgress: Object.freeze({
      completed,
      required: TRUSTED_MEMBER_PARTNER_TARGET,
    }),
    blockers: Object.freeze(blockers),
    strikeExpiresAtMs,
    appealPath,
  });
}

export function getTradingAvailability(
  state: TrustState,
  nowMs: number,
): TradingAvailability {
  const suspended =
    state.suspendedUntilMs !== null && state.suspendedUntilMs > nowMs;
  const blocked = suspended || state.restricted;
  return Object.freeze({
    canBuy: !blocked,
    canSell: !blocked,
    reliabilityWarning: activeStrikes(state, nowMs).length > 0,
    suspendedUntilMs: suspended ? state.suspendedUntilMs : null,
    restricted: state.restricted,
  });
}

export function getCheckoutAllowance(
  state: TrustState,
  input: Readonly<{
    nowMs: number;
    activeCommitmentCount: number;
    hasActiveCheckoutHold: boolean;
  }>,
): CheckoutAllowance {
  const tier = tierAt(state, input.nowMs);
  const limit = MEMBER_TIER_LIMITS[tier].activePurchases;
  const base = {
    activePurchaseLimit: limit,
    checkoutHoldLimit: 1 as const,
  };
  const availability = getTradingAvailability(state, input.nowMs);

  if (availability.restricted) {
    return Object.freeze({
      allowed: false,
      ...base,
      reason: "account-restricted" as const,
    });
  }
  if (!availability.canBuy) {
    return Object.freeze({
      allowed: false,
      ...base,
      reason: "account-suspended" as const,
    });
  }
  if (input.activeCommitmentCount >= limit) {
    return Object.freeze({
      allowed: false,
      ...base,
      reason: "purchase-capacity-reached" as const,
    });
  }
  if (input.hasActiveCheckoutHold) {
    return Object.freeze({
      allowed: false,
      ...base,
      reason: "checkout-hold-active" as const,
    });
  }
  return Object.freeze({ allowed: true, ...base });
}

export function getListingAllowance(
  state: TrustState,
  input: Readonly<{
    nowMs: number;
    activeListingCount: number;
    sellerActivated: boolean;
  }>,
): ListingAllowance {
  const tier = tierAt(state, input.nowMs);
  const limit = MEMBER_TIER_LIMITS[tier].activeListings;
  const availability = getTradingAvailability(state, input.nowMs);

  if (availability.restricted) {
    return Object.freeze({
      allowed: false,
      activeListingLimit: limit,
      reason: "account-restricted" as const,
    });
  }
  if (!availability.canSell) {
    return Object.freeze({
      allowed: false,
      activeListingLimit: limit,
      reason: "account-suspended" as const,
    });
  }
  if (!input.sellerActivated) {
    return Object.freeze({
      allowed: false,
      activeListingLimit: limit,
      reason: "seller-not-activated" as const,
    });
  }
  if (input.activeListingCount >= limit) {
    return Object.freeze({
      allowed: false,
      activeListingLimit: limit,
      reason: "listing-capacity-reached" as const,
    });
  }
  return Object.freeze({ allowed: true, activeListingLimit: limit });
}
