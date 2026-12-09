# Jualokal

Jualokal is a privacy-first marketplace concept for nearby secondhand handovers. It is designed for portable goods that can be inspected and exchanged close to home, without turning a neighborhood into a public catalogue or asking people to reveal where they live.

The project combines a persisted account foundation with a fictional, resettable Demo Mode. Judges can explore the complete marketplace story without sharing an identity, payment method, or real location. The richer marketplace transactions are a prototype; they are not real sales.

## Why we built it

Buying used goods nearby often means choosing between shipping, long-distance coordination, or an unstructured conversation with a stranger. Jualokal explores a smaller and more accountable model: verified members, fixed-price portable goods, privacy-safe nearby discovery, and seller-controlled handover arrangements.

Jualokal is not a delivery marketplace, public neighborhood inventory, physical browsing service, or general chat platform.

## What the Demo Mode shows

- Map and List discovery within a small local radius, using broad Distance Bands and coarse Seller markers instead of addresses or exact distance.
- Fixed-price listings with condition, defect, measurement, and fictional image disclosures.
- Structured Questions in place of free-form chat.
- A five-minute Checkout Hold, simulated payment, an unchangeable Purchase Snapshot, and simulated Escrow.
- Seller-led scheduling, simulated Presence Checks, ordered Buyer and Seller confirmations, and a simulated payout.
- Recovery paths for incomplete handovers, Material Mismatch, cancellations, no-shows, scheduling expiry, and Seller unavailability.
- Private trust progress, Safety Reports, Safety Hold, guided review, appeal, and account restriction.
- Reset Demo, which returns the current browser session to its original fictional state.

Two stories are best for a first walkthrough: a successful purchase and handover, followed by a contested Material Mismatch that ends in a simulated Buyer refund.

## Try it locally

```powershell
npm ci
npm run dev
```

Open [http://localhost:5173/?demo=1](http://localhost:5173/?demo=1). Demo Mode does not require an account, Firebase project or emulator, payment method, or device location.

Useful checks:

```powershell
npm run typecheck
npm test
npm run build
```

`npm test` starts the Firebase emulators and runs the browser suite against them, on phone and desktop projects. Set `PLAYWRIGHT_PORT` if port 5173 is already in use. See [`docs/submission/VIDEO_SCRIPT.md`](docs/submission/VIDEO_SCRIPT.md) for the guided demonstration.

## Real account foundation

Firebase Auth handles registration and sign-in. Firestore stores Public Identity, Admin verification decisions, and Seller Activation. The class demo uses an Admin to review verification requests.

Local development needs Node.js 24.12 or newer and JDK 21 or newer on your path. It uses the [Firebase Emulator Suite](https://firebase.google.com/docs/emulator-suite) without a Firebase account or credentials. In one terminal:

```bash
npm run emulators
```

In a second terminal, optionally seed the four fictional local starter accounts (safe to re-run anytime):

```bash
npm run seed:local
```

Then start the web app:

```bash
npm run dev
```

Open [http://localhost:5173/login](http://localhost:5173/login) to sign in with any starter account (or [http://localhost:5173/register](http://localhost:5173/register) to create a new account). All starter emails, names, sample Home Anchor coordinates, and payout numbers are fictional and emulator-only (shared local password: `jualokal-local-123`):

| Role | Email | Expected view |
| --- | --- | --- |
| Basic Member | `basic@jualokal.test` | Dashboard as Basic Member (1 active Purchase Commitment, 2 active listings) |
| Verified Member | `verified@jualokal.test` | Dashboard as Verified Member (3 active Purchase Commitments, 5 active listings) |
| Trusted Member (Seller) | `trusted-seller@jualokal.test` | Dashboard + active Seller Workspace with fictional sample Home Anchor & masked payout (`•••• 4242`) |
| Admin | `admin@jualokal.test` | Dashboard + Admin Console (`/admin` verification review queue) |

In development the app connects to the Auth (port 9099) and Firestore (port 8080) emulators automatically, using the demo project `demo-jualokal`. The Emulator UI at [http://127.0.0.1:4000](http://127.0.0.1:4000) shows the created accounts and profiles; emulator data is cleared when the emulators stop. "Continue with Google" opens the emulator's fake Google account picker.

The browser signs in with the Firebase client SDK, then the server exchanges the ID token for an httpOnly session cookie and does every privileged read and write with the Firebase Admin SDK. [`firestore.rules`](firestore.rules) let a signed-in member read only their own profile, give anonymous visitors nothing, and block all client writes. See [`.env.example`](.env.example) for the optional settings, including those for a real Firebase project, and [ADR 0021](docs/adr/0021-use-firebase-with-the-emulator-suite.md) for why Jualokal moved from Supabase to Firebase.

### Connect the shared class demo

1. In the intended Firebase project, register a **Web app**, enable **Email/Password** in Authentication, and create the **(default)** Cloud Firestore database in production mode. If using Google sign-in, also enable Google and add the demo hostname to Authentication’s authorized domains.
2. Run `Copy-Item .env.example .env.production.local` in PowerShell. In that file set `VITE_FIREBASE_USE_EMULATORS=false` and copy the web app’s project ID, API key, auth domain and app ID into the matching fields. Use this same project for every step. Vite includes these public settings at build time.
3. From the repository root, sign in to the Firebase CLI and publish the checked-in rules to the selected project. Replace `YOUR_PROJECT_ID` below with the ID from step 2. The deploy changes the active rules for the default database. In **Firestore Database → Rules**, compare the published source to [firestore.rules](firestore.rules) before using the app.

   ```powershell
   npx firebase login
   npx firebase deploy --only firestore:rules --project YOUR_PROJECT_ID
   ```

4. Give the **Node server** a service account for the same project with Firebase Authentication Admin and Cloud Datastore User access. Use the host’s attached service account where available. For a local server, point `GOOGLE_APPLICATION_CREDENTIALS` at a private file outside the checkout in the shell that starts the server. Start with both `FIREBASE_AUTH_EMULATOR_HOST` and `FIRESTORE_EMULATOR_HOST` unset. Keep private credentials out of all `VITE_` variables. [Firebase Admin SDK setup](https://firebase.google.com/docs/admin/setup)
5. Build and start the app. Serve the running Node app at one HTTPS address reachable by the phone and laptop. Both devices open that address. Rebuild and restart after changing web settings. For local emulator development, use the two local commands above (`npm run emulators` and `npm run dev`). They do not load `.env.production.local`.

   ```powershell
   npm run build
   npm start
   ```

**Check the live account flow**

1. On the laptop, register a dedicated demo Admin account at `/register` and complete Public Identity. The project owner can now match its UID in Firebase Authentication to `member_profiles/{uid}` in Firestore and set the existing Boolean `is_admin` to `true` on that profile. Refresh the dashboard to see **Admin Console**. The local seed accounts apply only to the emulators.
2. On the phone, register a separate member at the same address and complete Public Identity. Check that the dashboard shows **Basic Member**. Submit a verification request with fictional details.
3. On the laptop, open the Admin Console at `/admin` and approve that request. Reload the phone dashboard and check for **Verified Member**.
4. On the phone, choose **Activate selling**, place a fictional Home Anchor, enter fictional payout details, and accept the rules. On the laptop, use a separate browser profile to sign in as that member. Confirm that Seller Workspace persists, the payout number is masked, and the public profile contains neither the exact Home Anchor nor payout details.

## Privacy boundaries

Everything in Demo Mode is fictional: accounts, listings, locations, histories, payments, refunds, reviews, and moderation outcomes. It collects no real identity document, biometric, payment method, money, or private household location.

The product model deliberately limits what other members can see. Public Identity is a first name and last initial, or a mononymous name, plus a small Trust Summary. Home Anchors and the exact Pilot Area are never public. Browsing Location is a point-in-time snapshot rather than movement history. Buyers receive broad Distance Bands and coarse markers, not an address or exact distance.

Location is supporting evidence for a handover, never proof that two people met. Payment, Escrow, payout, refund, identity checks, and moderation are visibly simulated in this prototype.

## Built with Codex and GPT-5.6

The team used Codex to challenge the initial idea, turn ambiguous marketplace rules into a frozen product brief and nineteen decision records, break the work into bounded issues, implement product journeys, test exact timing and privacy boundaries, and review changes against both the product rules and repository standards.

The recorded core-build task connected discovery and checkout to seller-led scheduling, location-supported handover, ordered confirmations, final sale, simulated payout, and Reset Demo. Codex was especially useful for mapping dependencies before edits, writing boundary and privacy tests, joining several account and transaction states into one resettable story, and finding problems during independent review.

The team remained responsible for product decisions, review, visual acceptance, and what ultimately shipped. The detailed evidence trail is in [`docs/submission/CODEX_BUILD_LOG.md`](docs/submission/CODEX_BUILD_LOG.md).

## Main tools

Jualokal is a mobile-first web application built with React, TanStack Start and Router, TypeScript, Vite, Tailwind CSS, Firebase, and Playwright.

## License

Released under the [MIT License](LICENSE).
