import { deleteApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const AUTH_EMULATOR_HOST = process.env.VITE_FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const FIRESTORE_EMULATOR_HOST =
  process.env.VITE_FIREBASE_FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const PROJECT_ID = process.env.VITE_FIREBASE_PROJECT_ID || "demo-jualokal";
const LOCAL_PASSWORD = "jualokal-local-123";
const LOCAL_HOST_PATTERN = /^(127\.0\.0\.1|localhost):\d+$/;

function assertLocalEmulatorTarget() {
  if (process.env.VITE_FIREBASE_USE_EMULATORS === "false") {
    throw new Error(
      "Refusing to run local starter seed while VITE_FIREBASE_USE_EMULATORS is false.",
    );
  }
  if (
    !LOCAL_HOST_PATTERN.test(AUTH_EMULATOR_HOST) ||
    !LOCAL_HOST_PATTERN.test(FIRESTORE_EMULATOR_HOST)
  ) {
    throw new Error(
      `Refusing to seed non-local emulator hosts (auth=${AUTH_EMULATOR_HOST}, firestore=${FIRESTORE_EMULATOR_HOST}).`,
    );
  }
  if (!PROJECT_ID.startsWith("demo-")) {
    throw new Error(
      `Refusing to run local starter seed against non-demo project "${PROJECT_ID}". Use a demo-* project with the Firebase Emulator Suite.`,
    );
  }
}

async function assertEmulatorsReachable() {
  const checks = [
    ["Auth", `http://${AUTH_EMULATOR_HOST}/`],
    ["Firestore", `http://${FIRESTORE_EMULATOR_HOST}/`],
  ];
  for (const [label, url] of checks) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(3000) });
    } catch {
      throw new Error(
        `Could not reach the local Firebase ${label} emulator at ${url}. Start it first with: npm run emulators`,
      );
    }
  }
}

const BASE_PROFILE = {
  profile_picture_path: null,
  identity_verification_status: "unverified",
  verification_provider_reference: null,
  successful_handover_count: 0,
  transaction_partner_count: 0,
  successful_partner_ids: [],
  qualifying_partner_ids: [],
  member_tier: "basic",
  is_admin: false,
  active_strike_count: 0,
  suspended_until_ms: null,
  has_tier_blocker: false,
  is_restricted: false,
  seller_activated: false,
  public_location: null,
};

// All starter accounts, names, sample coordinates, and payout digits are
// strictly fictional and intended ONLY for local Firebase Emulator development.
// UIDs stay strictly alphanumeric to match server member ID validation.
const STARTER_ACCOUNTS = [
  {
    uid: "starterBasic",
    role: "Basic Member",
    email: "basic@jualokal.test",
    displayName: "Budi S",
    expectedView: "Dashboard as Basic Member (1 purchase / 2 listings)",
    profile: {
      ...BASE_PROFILE,
      public_first_name: "Budi",
      public_last_initial: "S",
    },
    privateSeller: null,
  },
  {
    uid: "starterVerified",
    role: "Verified Member",
    email: "verified@jualokal.test",
    displayName: "Sari P",
    expectedView: "Dashboard as Verified Member (3 purchases / 5 listings)",
    profile: {
      ...BASE_PROFILE,
      public_first_name: "Sari",
      public_last_initial: "P",
      identity_verification_status: "verified",
      verification_provider_reference: "local-starter-verified",
      successful_handover_count: 2,
      transaction_partner_count: 2,
      successful_partner_ids: ["starterPartner1", "starterPartner2"],
      qualifying_partner_ids: ["starterPartner1", "starterPartner2"],
      member_tier: "verified",
    },
    privateSeller: null,
  },
  {
    uid: "starterTrustedSeller",
    role: "Trusted Member (Seller)",
    email: "trusted-seller@jualokal.test",
    displayName: "Dimas R",
    expectedView: "Dashboard + active Seller Workspace (5 purchases / 10 listings)",
    profile: {
      ...BASE_PROFILE,
      public_first_name: "Dimas",
      public_last_initial: "R",
      identity_verification_status: "verified",
      verification_provider_reference: "local-starter-trusted",
      successful_handover_count: 5,
      transaction_partner_count: 5,
      successful_partner_ids: [
        "starterPartner1",
        "starterPartner2",
        "starterPartner3",
        "starterPartner4",
        "starterPartner5",
      ],
      qualifying_partner_ids: [
        "starterPartner1",
        "starterPartner2",
        "starterPartner3",
        "starterPartner4",
        "starterPartner5",
      ],
      member_tier: "trusted",
      seller_activated: true,
      // Deterministic approximate offset (~720 m from the fictional sample anchor)
      // so repeated runs remain idempotent without drifting coordinates.
      public_location: { lat: -6.9125, lng: 107.6148 },
    },
    privateSeller: {
      home_anchor: { lat: -6.9175, lng: 107.6191 },
      home_anchor_address: "Fictional Sample Street No. 10, Example District",
      home_anchor_landmark: "Sample corner park (fictional local seed)",
      payout_provider: "BCA",
      payout_account_number: "0000004242",
      payout_account_holder: "Dimas R (Local Test)",
    },
  },
  {
    uid: "starterAdmin",
    role: "Admin",
    email: "admin@jualokal.test",
    displayName: "Admin J",
    expectedView: "Dashboard + Admin Console (/admin review queue)",
    profile: {
      ...BASE_PROFILE,
      public_first_name: "Admin",
      public_last_initial: "J",
      identity_verification_status: "verified",
      verification_provider_reference: "local-starter-admin",
      member_tier: "verified",
      is_admin: true,
    },
    privateSeller: null,
  },
];

const DEMO_CLASS_EXTRA_ACCOUNTS = [
  {
    uid: "starterAdminTwo",
    role: "Admin 2 (Appeal Reviewer)",
    email: "admin2@jualokal.test",
    displayName: "Admin R",
    expectedView: "Dashboard + Admin Console (/admin second reviewer for Safety Appeals)",
    profile: {
      ...BASE_PROFILE,
      public_first_name: "Admin",
      public_last_initial: "R",
      identity_verification_status: "verified",
      verification_provider_reference: "local-starter-admin-2",
      member_tier: "verified",
      is_admin: true,
    },
    privateSeller: null,
  },
];

async function upsertAuthUser(auth, account) {
  let targetUid = account.uid;

  try {
    await auth.getUser(targetUid);
    await auth.updateUser(targetUid, {
      email: account.email,
      password: LOCAL_PASSWORD,
      displayName: account.displayName,
      emailVerified: true,
      disabled: false,
    });
    return { uid: targetUid, action: "updated" };
  } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
  }

  try {
    const existingByEmail = await auth.getUserByEmail(account.email);
    targetUid = existingByEmail.uid;
    await auth.updateUser(targetUid, {
      password: LOCAL_PASSWORD,
      displayName: account.displayName,
      emailVerified: true,
      disabled: false,
    });
    return { uid: targetUid, action: "updated" };
  } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
  }

  await auth.createUser({
    uid: targetUid,
    email: account.email,
    password: LOCAL_PASSWORD,
    displayName: account.displayName,
    emailVerified: true,
  });
  return { uid: targetUid, action: "created" };
}

async function seedLocalAccounts() {
  assertLocalEmulatorTarget();
  await assertEmulatorsReachable();

  const includeDemoClass = process.argv.includes("--demo-class");
  const accountsToSeed = includeDemoClass
    ? [...STARTER_ACCOUNTS, ...DEMO_CLASS_EXTRA_ACCOUNTS]
    : STARTER_ACCOUNTS;

  process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;
  process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_EMULATOR_HOST;

  const app = getApps()[0] ?? initializeApp({ projectId: PROJECT_ID });
  try {
    const auth = getAuth(app);
    const db = getFirestore(app);
    const summary = [];

    for (const account of accountsToSeed) {
      const { uid, action } = await upsertAuthUser(auth, account);
      const profileRef = db.collection("member_profiles").doc(uid);
      const existingProfile = await profileRef.get();

      const isVerified = account.profile.identity_verification_status === "verified";
      const profilePayload = {
        member_id: uid,
        ...account.profile,
        identity_verified_at: isVerified
          ? existingProfile.get("identity_verified_at") ?? FieldValue.serverTimestamp()
          : null,
        created_at: existingProfile.get("created_at") ?? FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      };
      await profileRef.set(profilePayload, { merge: true });

      if (account.privateSeller) {
        const privateRef = db.collection("seller_private_profiles").doc(uid);
        const existingPrivate = await privateRef.get();
        await privateRef.set(
          {
            member_id: uid,
            ...account.privateSeller,
            rules_accepted_at:
              existingPrivate.get("rules_accepted_at") ?? FieldValue.serverTimestamp(),
            activated_at: existingPrivate.get("activated_at") ?? FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
      }

      summary.push({
        Role: account.role,
        Email: account.email,
        Password: LOCAL_PASSWORD,
        Status: action,
        View: account.expectedView,
      });
    }

    console.log(
      `\nSeeded ${summary.length} local starter accounts into emulator project "${PROJECT_ID}":\n`,
    );
    console.table(summary);
    console.log("Sign in locally at http://localhost:5173/login (all data above is fictional).\n");
  } finally {
    await deleteApp(app);
  }
}

seedLocalAccounts().catch((error) => {
  console.error(`\n[seed:local] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
