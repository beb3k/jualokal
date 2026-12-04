import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  applyVerificationOutcome,
  getAdminAuth,
  getAdminFirestore,
  isIdentityVerifiedStatus,
  memberProfileRef,
  verificationRequestRef,
  verificationRequestsCollection,
  type MemberProfile,
  type VerificationRequestDocument,
  type VerificationRequestStatus,
} from "./firebase.server";
import type { MemberTier } from "@/trust";

const SESSION_COOKIE = "__session";
const MVP_PROVIDER = "mvp-admin-review" as const;

export type MemberVerificationRequestSummary = {
  status: VerificationRequestStatus;
  nameConfirmation: string;
  contactReference: string;
  note: string | null;
  rejectionReason: string | null;
  submittedAtMs: number;
  reviewedAtMs: number | null;
};

export type AdminPendingVerificationItem = {
  memberId: string;
  publicIdentity: string;
  nameConfirmation: string;
  contactReference: string;
  note: string | null;
  submittedAtMs: number;
};

type SubmitVerificationInput = {
  nameConfirmation: string;
  contactReference: string;
  note: string | null;
};

type ReviewVerificationInput = {
  memberId: string;
  decision: "approve" | "reject";
  rejectionReason: string | null;
};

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

function formatPublicIdentity(profile: MemberProfile | undefined): string {
  if (!profile || !profile.public_first_name) return "Member";
  return [profile.public_first_name, profile.public_last_initial]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
}

function toMemberSummary(
  raw: Partial<VerificationRequestDocument>,
): MemberVerificationRequestSummary | null {
  if (
    (raw.status !== "pending" && raw.status !== "approved" && raw.status !== "rejected") ||
    typeof raw.name_confirmation !== "string" ||
    typeof raw.contact_reference !== "string"
  ) {
    return null;
  }
  return {
    status: raw.status,
    nameConfirmation: raw.name_confirmation,
    contactReference: raw.contact_reference,
    note: typeof raw.note === "string" ? raw.note : null,
    rejectionReason: typeof raw.rejection_reason === "string" ? raw.rejection_reason : null,
    submittedAtMs: raw.submitted_at?.toMillis?.() ?? Date.now(),
    reviewedAtMs: raw.reviewed_at?.toMillis?.() ?? null,
  };
}

function parseSubmitVerificationInput(input: unknown): SubmitVerificationInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Verification request details are required.");
  }
  const data = input as Record<string, unknown>;
  const nameConfirmation =
    typeof data.nameConfirmation === "string" ? data.nameConfirmation.trim() : "";
  if (nameConfirmation.length < 2 || nameConfirmation.length > 100) {
    throw new Error("Enter your name confirmation (2 to 100 characters).");
  }

  const contactReference =
    typeof data.contactReference === "string" ? data.contactReference.trim() : "";
  if (contactReference.length < 5 || contactReference.length > 120) {
    throw new Error("Enter a phone number or campus/student email (5 to 120 characters).");
  }

  const noteRaw = typeof data.note === "string" ? data.note.trim() : "";
  if (noteRaw.length > 300) {
    throw new Error("Optional note must be 300 characters or fewer.");
  }

  return {
    nameConfirmation,
    contactReference,
    note: noteRaw.length > 0 ? noteRaw : null,
  };
}

function parseReviewVerificationInput(input: unknown): ReviewVerificationInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Review decision is required.");
  }
  const data = input as Record<string, unknown>;
  const memberId = typeof data.memberId === "string" ? data.memberId.trim() : "";
  if (!/^[A-Za-z0-9]{1,128}$/.test(memberId)) {
    throw new Error("Valid member ID is required.");
  }
  if (data.decision !== "approve" && data.decision !== "reject") {
    throw new Error("Review decision must be approve or reject.");
  }

  const rejectionReasonRaw =
    typeof data.rejectionReason === "string" ? data.rejectionReason.trim() : "";
  if (data.decision === "reject") {
    if (rejectionReasonRaw.length < 5 || rejectionReasonRaw.length > 300) {
      throw new Error("Provide a short private rejection reason (5 to 300 characters).");
    }
  }

  return {
    memberId,
    decision: data.decision,
    rejectionReason: data.decision === "reject" ? rejectionReasonRaw : null,
  };
}

export const getMyVerificationRequest = createServerFn({ method: "GET" }).handler(
  async (): Promise<MemberVerificationRequestSummary | null> => {
    const user = await getSessionUser();
    if (user === null) return null;

    const snap = await verificationRequestRef(user.id).get();
    if (!snap.exists) return null;
    return toMemberSummary(snap.data() as Partial<VerificationRequestDocument>);
  },
);

export const submitVerificationRequest = createServerFn({ method: "POST" })
  .validator(parseSubmitVerificationInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; request: MemberVerificationRequestSummary } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const profileRef = memberProfileRef(user.id);
      const requestRef = verificationRequestRef(user.id);

      try {
        const created = await getAdminFirestore().runTransaction(async (transaction) => {
          const [profileSnap, requestSnap] = await Promise.all([
            transaction.get(profileRef),
            transaction.get(requestRef),
          ]);
          const profile = profileSnap.data() as MemberProfile | undefined;
          if (!profile || !profile.public_first_name) {
            throw new Error("Complete your Public Identity before requesting verification.");
          }
          if (profile.is_restricted) {
            throw new Error("This account cannot request verification.");
          }
          if (isIdentityVerifiedStatus(profile.identity_verification_status)) {
            throw new Error("Your identity is already verified.");
          }
          const existing = requestSnap.data() as Partial<VerificationRequestDocument> | undefined;
          if (existing?.status === "pending") {
            throw new Error("A verification request is already pending Admin review.");
          }

          const nowMs = Date.now();
          const providerReference = `${MVP_PROVIDER}/${user.id}/${nowMs}`;

          transaction.set(requestRef, {
            member_id: user.id,
            name_confirmation: data.nameConfirmation,
            contact_reference: data.contactReference,
            note: data.note,
            status: "pending",
            provider: MVP_PROVIDER,
            provider_reference: providerReference,
            rejection_reason: null,
            reviewed_by: null,
            submitted_at: FieldValue.serverTimestamp(),
            reviewed_at: null,
            updated_at: FieldValue.serverTimestamp(),
          });

          applyVerificationOutcome(transaction, {
            memberId: user.id,
            profile,
            outcome: "pending",
            providerReference,
          });

          return {
            status: "pending" as const,
            nameConfirmation: data.nameConfirmation,
            contactReference: data.contactReference,
            note: data.note,
            rejectionReason: null,
            submittedAtMs: nowMs,
            reviewedAtMs: null,
          };
        });

        return { ok: true, request: created };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not submit verification request. Try again.",
        };
      }
    },
  );

export const listPendingVerificationRequests = createServerFn({ method: "GET" }).handler(
  async (): Promise<
    { ok: true; requests: AdminPendingVerificationItem[] } | { ok: false; message: string }
  > => {
    const user = await getSessionUser();
    if (user === null) {
      return { ok: false, message: "Sign in required." };
    }

    const adminSnap = await memberProfileRef(user.id).get();
    const adminProfile = adminSnap.data() as MemberProfile | undefined;
    if (!adminProfile || adminProfile.is_restricted || !adminProfile.is_admin) {
      return { ok: false, message: "Admin access required." };
    }

    const pendingSnap = await verificationRequestsCollection()
      .where("status", "==", "pending")
      .get();

    const rawRequests: Array<{ memberId: string; raw: VerificationRequestDocument }> = [];
    for (const doc of pendingSnap.docs) {
      const raw = doc.data() as Partial<VerificationRequestDocument>;
      if (
        typeof raw.member_id !== "string" ||
        typeof raw.name_confirmation !== "string" ||
        typeof raw.contact_reference !== "string"
      ) {
        continue;
      }
      rawRequests.push({ memberId: raw.member_id, raw: raw as VerificationRequestDocument });
    }

    if (rawRequests.length === 0) {
      return { ok: true, requests: [] };
    }

    const profileRefs = rawRequests.map(({ memberId }) => memberProfileRef(memberId));
    const profileSnaps = await getAdminFirestore().getAll(...profileRefs);
    const profiles = new Map<string, MemberProfile>();
    for (const snap of profileSnaps) {
      const profile = snap.data() as MemberProfile | undefined;
      if (snap.exists && profile) profiles.set(snap.id, profile);
    }

    const items: AdminPendingVerificationItem[] = rawRequests.map(({ memberId, raw }) => ({
      memberId,
      publicIdentity: formatPublicIdentity(profiles.get(memberId)),
      nameConfirmation: raw.name_confirmation,
      contactReference: raw.contact_reference,
      note: typeof raw.note === "string" ? raw.note : null,
      submittedAtMs: raw.submitted_at?.toMillis?.() ?? Date.now(),
    }));
    items.sort((a, b) => a.submittedAtMs - b.submittedAtMs);

    return { ok: true, requests: items };
  },
);

export const reviewVerificationRequest = createServerFn({ method: "POST" })
  .validator(parseReviewVerificationInput)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; memberId: string; decision: "approve" | "reject"; nextTier: MemberTier }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Sign in required." };
      }

      const adminRef = memberProfileRef(user.id);
      const targetProfileRef = memberProfileRef(data.memberId);
      const requestRef = verificationRequestRef(data.memberId);

      try {
        const nextTier = await getAdminFirestore().runTransaction(async (transaction) => {
          const [adminSnap, targetSnap, requestSnap] = await Promise.all([
            transaction.get(adminRef),
            transaction.get(targetProfileRef),
            transaction.get(requestRef),
          ]);

          const adminProfile = adminSnap.data() as MemberProfile | undefined;
          if (!adminProfile || adminProfile.is_restricted || !adminProfile.is_admin) {
            throw new Error("Admin access required.");
          }

          const targetProfile = targetSnap.data() as MemberProfile | undefined;
          if (!targetSnap.exists || !targetProfile) {
            throw new Error("Member profile not found.");
          }

          const request = requestSnap.data() as Partial<VerificationRequestDocument> | undefined;
          if (!requestSnap.exists || request?.status !== "pending") {
            throw new Error("No pending verification request found for this member.");
          }

          const providerReference =
            typeof request.provider_reference === "string" && request.provider_reference
              ? request.provider_reference
              : `${MVP_PROVIDER}/${data.memberId}/${Date.now()}`;

          transaction.update(requestRef, {
            status: data.decision === "approve" ? "approved" : "rejected",
            rejection_reason: data.rejectionReason,
            reviewed_by: user.id,
            reviewed_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });

          return applyVerificationOutcome(transaction, {
            memberId: data.memberId,
            profile: targetProfile,
            outcome: data.decision === "approve" ? "verified" : "rejected",
            providerReference,
          });
        });

        return { ok: true, memberId: data.memberId, decision: data.decision, nextTier };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error ? error.message : "Could not record verification decision.",
        };
      }
    },
  );
