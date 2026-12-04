import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie, getRequestUrl, setCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  getAdminAuth,
  getAdminFirestore,
  hasProfileTierBlocker,
  isIdentityVerifiedStatus,
  isMemberSuspended,
  loadOrCreateMemberProfile,
  memberProfileRef,
  resolveMemberTier,
  sellerPrivateProfileRef,
} from "./firebase.server";
import type { MemberProfile, SellerPrivateProfileDocument } from "./firebase.server";
import {
  isValidMapPoint,
  maskPayoutAccountNumber,
  type SellerProfileState,
} from "@/seller-domain";
import {
  MEMBER_TIER_LIMITS,
  TRUSTED_MEMBER_PARTNER_TARGET,
  projectPublicMemberProfile,
  type MemberTier,
  type PublicMemberProfile,
} from "@/trust";

const SESSION_COOKIE = "__session";
const SESSION_LIFETIME_MS = 5 * 24 * 60 * 60 * 1000;
const RECENT_SIGN_IN_SECONDS = 5 * 60;

type SessionInput = { idToken: string };

type PublicIdentityInput = {
  publicFirstName: string;
  publicLastName: string | null;
};

type PublicProfileInput = { memberId: string };

type ProfilePictureInput = { path: string | null };

type SavePublicIdentityResult =
  | { status: "saved" }
  | { status: "authentication-required" }
  | { status: "error" };

type CurrentMemberBase = {
  id: string;
  email: string;
  profilePicturePath: string | null;
  identityVerified: boolean;
  successfulHandoverCount: number;
  transactionPartnerCount: number;
  qualifyingPartnerCount: number;
  activeStrikeCount: number;
  hasTierBlocker: boolean;
  memberTier: MemberTier;
  activePurchaseLimit: 1 | 3 | 5;
  activeListingLimit: 2 | 5 | 10;
  isAdmin: boolean;
  restricted: boolean;
  suspendedUntilMs: number | null;
  seller: SellerProfileState;
};

type CurrentMember =
  | (CurrentMemberBase & {
      publicIdentityComplete: false;
      publicFirstName: null;
      publicLastInitial: null;
    })
  | (CurrentMemberBase & {
      publicIdentityComplete: true;
      publicFirstName: string;
      publicLastInitial: string | null;
    });

function parseSessionInput(input: unknown): SessionInput {
  if (
    typeof input !== "object" ||
    input === null ||
    !("idToken" in input) ||
    typeof input.idToken !== "string" ||
    input.idToken.trim() === "" ||
    input.idToken.length > 8192
  ) {
    throw new Error("A Firebase ID token is required.");
  }

  return { idToken: input.idToken };
}

function parsePublicIdentityInput(input: unknown): PublicIdentityInput {
  if (
    typeof input !== "object" ||
    input === null ||
    !("publicFirstName" in input) ||
    typeof input.publicFirstName !== "string"
  ) {
    throw new Error("First name is required.");
  }

  const publicFirstName = input.publicFirstName.trim();
  const publicLastName =
    "publicLastName" in input && typeof input.publicLastName === "string"
      ? input.publicLastName.trim()
      : "";

  if (publicFirstName.length === 0 || publicFirstName.length > 50 || publicLastName.length > 100) {
    throw new Error("Enter a valid Public Identity name.");
  }

  return {
    publicFirstName,
    publicLastName: publicLastName.length === 0 ? null : publicLastName,
  };
}

function parsePublicProfileInput(input: unknown): PublicProfileInput {
  if (
    typeof input !== "object" ||
    input === null ||
    !("memberId" in input) ||
    typeof input.memberId !== "string" ||
    !/^[A-Za-z0-9]{1,128}$/.test(input.memberId)
  ) {
    throw new Error("Valid member ID is required.");
  }

  return { memberId: input.memberId };
}

function parseProfilePictureInput(input: unknown): ProfilePictureInput {
  if (typeof input !== "object" || input === null || !("path" in input)) {
    throw new Error("Profile picture path is required.");
  }

  if (input.path === null) return { path: null };
  if (typeof input.path !== "string" || input.path.trim() === "") {
    throw new Error("Profile picture path is invalid.");
  }

  return { path: input.path.trim() };
}

function isSecureRequest() {
  return new URL(getRequestUrl()).protocol === "https:";
}

// Returns the signed-in member's Firebase user, or null when the session cookie
// is missing, expired, or revoked by sign-out.
async function getSessionUser() {
  const sessionCookie = getCookie(SESSION_COOKIE);
  if (!sessionCookie) return null;

  try {
    const decoded = await getAdminAuth().verifySessionCookie(sessionCookie, true);
    return { id: decoded.uid, email: decoded.email ?? "" };
  } catch {
    deleteCookie(SESSION_COOKIE, { path: "/" });
    return null;
  }
}

export const createSession = createServerFn({ method: "POST" })
  .validator(parseSessionInput)
  .handler(async ({ data }) => {
    const auth = getAdminAuth();

    try {
      const decoded = await auth.verifyIdToken(data.idToken, true);
      if (Date.now() / 1000 - decoded.auth_time > RECENT_SIGN_IN_SECONDS) {
        return { ok: false };
      }

      const sessionCookie = await auth.createSessionCookie(data.idToken, {
        expiresIn: SESSION_LIFETIME_MS,
      });
      await loadOrCreateMemberProfile(decoded.uid);

      setCookie(SESSION_COOKIE, sessionCookie, {
        httpOnly: true,
        maxAge: SESSION_LIFETIME_MS / 1000,
        path: "/",
        sameSite: "lax",
        secure: isSecureRequest(),
      });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

export const getCurrentMember = createServerFn({ method: "GET" }).handler(
  async (): Promise<CurrentMember | null> => {
    const user = await getSessionUser();
    if (user === null) return null;

    const profile = await loadOrCreateMemberProfile(user.id);
    const privateSellerSnap = profile.seller_activated
      ? await sellerPrivateProfileRef(user.id).get()
      : null;
    const privateSeller = privateSellerSnap?.exists
      ? (privateSellerSnap.data() as Partial<SellerPrivateProfileDocument>)
      : undefined;
    const memberTier = resolveMemberTier(profile);
    const limits = MEMBER_TIER_LIMITS[memberTier];
    const identityVerified = isIdentityVerifiedStatus(profile.identity_verification_status);
    const qualifyingPartnerCount = Math.min(
      Array.isArray(profile.qualifying_partner_ids) ? profile.qualifying_partner_ids.length : 0,
      TRUSTED_MEMBER_PARTNER_TARGET,
    );
    const payoutSummary =
      typeof privateSeller?.payout_provider === "string" &&
      typeof privateSeller?.payout_account_number === "string" &&
      typeof privateSeller?.payout_account_holder === "string"
        ? {
            provider: privateSeller.payout_provider,
            maskedAccountNumber: maskPayoutAccountNumber(privateSeller.payout_account_number),
            accountHolderName: privateSeller.payout_account_holder,
          }
        : null;

    const currentMember: CurrentMemberBase = {
      id: user.id,
      email: user.email,
      profilePicturePath: profile.profile_picture_path,
      identityVerified,
      successfulHandoverCount: profile.successful_handover_count,
      transactionPartnerCount: profile.transaction_partner_count,
      qualifyingPartnerCount,
      activeStrikeCount:
        typeof profile.active_strike_count === "number" &&
        Number.isFinite(profile.active_strike_count)
          ? profile.active_strike_count
          : 0,
      hasTierBlocker: hasProfileTierBlocker(profile),
      memberTier,
      activePurchaseLimit: limits.activePurchases,
      activeListingLimit: limits.activeListings,
      isAdmin: Boolean(profile.is_admin),
      restricted: profile.is_restricted,
      suspendedUntilMs: isMemberSuspended(profile) ? (profile.suspended_until_ms ?? null) : null,
      seller: {
        sellerActivated: Boolean(profile.seller_activated),
        homeAnchor: isValidMapPoint(privateSeller?.home_anchor) ? privateSeller.home_anchor : null,
        publicLocation: isValidMapPoint(profile.public_location) ? profile.public_location : null,
        homeAnchorAddress:
          typeof privateSeller?.home_anchor_address === "string"
            ? privateSeller.home_anchor_address
            : null,
        homeAnchorLandmark:
          typeof privateSeller?.home_anchor_landmark === "string"
            ? privateSeller.home_anchor_landmark
            : null,
        payoutSummary,
      },
    };

    if (profile.public_first_name === null || profile.public_first_name.trim() === "") {
      return {
        ...currentMember,
        publicIdentityComplete: false,
        publicFirstName: null,
        publicLastInitial: null,
      };
    }

    return {
      ...currentMember,
      publicIdentityComplete: true,
      publicFirstName: profile.public_first_name,
      publicLastInitial: profile.public_last_initial,
    };
  },
);

// Ends every session for this member, matching the previous global sign-out.
export const signOut = createServerFn({ method: "POST" }).handler(async () => {
  const user = await getSessionUser();
  deleteCookie(SESSION_COOKIE, { path: "/" });
  if (user === null) return { ok: true };

  try {
    await getAdminAuth().revokeRefreshTokens(user.id);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

// One-step Public Identity setup right after sign-up or first Google sign-in.
// Stores ONLY first name and optional last initial (discarding the full last
// name immediately) and admits the account as a Basic Member without
// self-approving Identity Verification.
export const savePublicIdentity = createServerFn({ method: "POST" })
  .validator(parsePublicIdentityInput)
  .handler(async ({ data }): Promise<SavePublicIdentityResult> => {
    const user = await getSessionUser();
    if (user === null) return { status: "authentication-required" };

    const ref = memberProfileRef(user.id);
    const lastInitial =
      data.publicLastName === null ? null : data.publicLastName.charAt(0).toUpperCase();

    try {
      await getAdminFirestore().runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const profile = snapshot.data() as MemberProfile | undefined;
        if (!profile || profile.is_restricted) {
          throw new Error("Member profile is unavailable.");
        }
        if (profile.public_first_name !== null && profile.public_first_name.trim() !== "") {
          throw new Error("Public Identity is already set.");
        }

        transaction.update(ref, {
          public_first_name: data.publicFirstName,
          public_last_initial: lastInitial,
          updated_at: FieldValue.serverTimestamp(),
        });
      });
      return { status: "saved" };
    } catch {
      return { status: "error" };
    }
  });

export const getPublicMemberProfile = createServerFn({ method: "GET" })
  .validator(parsePublicProfileInput)
  .handler(async ({ data }): Promise<PublicMemberProfile | null> => {
    const user = await getSessionUser();
    if (user === null) return null;

    const [requesterSnapshot, targetSnapshot] = await Promise.all([
      memberProfileRef(user.id).get(),
      memberProfileRef(data.memberId).get(),
    ]);
    const requester = requesterSnapshot.data() as MemberProfile | undefined;
    const profile = targetSnapshot.data() as MemberProfile | undefined;

    if (
      !requester ||
      !requester.public_first_name ||
      requester.is_restricted ||
      !profile
    ) {
      return null;
    }

    return projectPublicMemberProfile({
      memberId: profile.member_id,
      publicFirstName: profile.public_first_name,
      publicLastInitial: profile.public_last_initial,
      profilePicturePath: profile.profile_picture_path,
      identityVerified: isIdentityVerifiedStatus(profile.identity_verification_status),
      successfulHandoverCount: profile.successful_handover_count,
      differentPartnerCount: profile.transaction_partner_count,
      memberTier: resolveMemberTier(profile),
      restricted: profile.is_restricted || isMemberSuspended(profile),
    });
  });

export const updateCurrentProfilePicture = createServerFn({ method: "POST" })
  .validator(parseProfilePictureInput)
  .handler(async ({ data }) => {
    const user = await getSessionUser();
    if (user === null) return { ok: false };
    if (data.path !== null && !data.path.startsWith(`${user.id}/`)) return { ok: false };

    try {
      await memberProfileRef(user.id).update({
        profile_picture_path: data.path,
        updated_at: FieldValue.serverTimestamp(),
      });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
