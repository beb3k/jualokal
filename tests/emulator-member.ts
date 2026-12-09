import { randomUUID } from "node:crypto";
import { expect, type BrowserContext } from "@playwright/test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export async function signIn(
  context: BrowserContext,
  profile: { member_tier?: "basic" | "verified" | "trusted"; seller_activated?: boolean } = {},
) {
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  const app = getApps()[0] ?? initializeApp({ projectId: "demo-jualokal" });
  const signup = await context.request.post(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key",
    {
      data: {
        email: `photo-${randomUUID()}@example.com`,
        password: "correct-password",
        returnSecureToken: true,
      },
    },
  );
  expect(signup.ok()).toBe(true);
  const { idToken, localId } = await signup.json();
  const cookie = await getAuth(app).createSessionCookie(idToken, { expiresIn: 600000 });
  await context.addCookies([{ name: "__session", value: cookie, domain: "localhost", path: "/" }]);
  const point = { lat: -6.9, lng: 107.61 };
  const tier = profile.member_tier ?? "verified";
  const db = getFirestore(app);
  await db
    .collection("member_profiles")
    .doc(localId)
    .set({
      member_id: localId,
      identity_verification_status: tier === "basic" ? "unverified" : "verified",
      public_first_name: "Photo",
      public_last_initial: "S",
      seller_activated: true,
      is_restricted: false,
      member_tier: tier,
      successful_handover_count: 0,
      transaction_partner_count: 0,
      profile_picture_path: null,
      public_location: { lat: point.lat, lng: point.lng + 0.004 },
      ...profile,
    });
  await db.collection("seller_private_profiles").doc(localId).set({
    member_id: localId,
    home_anchor: point,
    home_anchor_address: "Fictional Test Street, Bandung",
    home_anchor_landmark: null,
    payout_provider: "BCA",
    payout_account_number: "0000001234",
    payout_account_holder: "Photo S",
  });
  return { uid: localId as string, db, idToken: idToken as string };
}
