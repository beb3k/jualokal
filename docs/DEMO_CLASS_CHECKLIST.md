# Class Demo Checklist (Group 3: Payment, Disputes, Safety & Appeals)

This checklist verifies the server-side boundaries, privacy guarantees, and multi-account workflows for the Jualokal class demo on branch `payment`.

## 1. Separate Accounts Setup

Run the Firebase Emulators and seed the class-demo accounts (Buyer, Seller, Admin 1, and Admin 2 for independent Safety Appeals):

```powershell
npm run emulators
```

In a second terminal:

```powershell
npm run seed:demo-class
npm run dev
```

| Role | Email | Password | Purpose |
| --- | --- | --- | --- |
| Buyer | `verified@jualokal.test` | `jualokal-local-123` | Browse, Checkout Hold, Midtrans Snap Sandbox, Material Mismatch, Safety Report |
| Seller | `trusted-seller@jualokal.test` | `jualokal-local-123` | Publish listing, schedule COD, respond to disputes, file/receive Safety Report |
| Admin 1 | `admin@jualokal.test` | `jualokal-local-123` | `/admin` Dispute Mediation & initial Safety Report review |
| Admin 2 | `admin2@jualokal.test` | `jualokal-local-123` | `/admin` independent reviewer for `appealSafetyFinding` |

Use separate browser profiles/incognito windows for Buyer, Seller, Admin 1, and Admin 2.

## 2. Server-Side Verification Checklist

- [ ] **G3-1 & G3-2 (Midtrans Snap Sandbox — `src/utils/payments.ts`)**:
  - Buyer selects `QRIS`, `Virtual Account`, or `E-Wallet` after starting a 5-minute Checkout Hold.
  - Clicking **Simulasi Browser Return (Tidak Menandai Paid)** logs `browser_return_observed` in `settlement_history`, keeps `status: "pending"`, and **never** sets `paid` or creates an order.
  - Simulating **Expired** (`expire`) or **Late Settlement** (`simulatedTiming: "late"`) releases the hold and records the rejection in settlement history without creating an order.
  - Clicking **Verifikasi Pembayaran On-Time (Server)** creates the order atomically (`escrow_status: "held"`, `midtrans_order_id` recorded, `settlement_history` populated).
- [ ] **G3-3 (Material Mismatch — `submitMaterialMismatch`)**:
  - Buyer opens an order in `handover_scheduled` and submits a Material Mismatch claim with 0 to 5 evidence photos via `/api/photos?purpose=complaint`.
  - Excluded reasons (`changed-mind`, `subjective-dislike`, `fit-without-misdescription`) and >5 photos are rejected server-side.
- [ ] **G3-4 (Admin Dispute Resolution — `adminResolveDispute`)**:
  - Non-admin accounts are redirected from `/admin` and rejected by `adminResolveDispute` and `listAdminDisputes`.
  - Admin 1 resolves disputed/escalated orders with `refund_buyer` or `release_seller` plus a required explanation (min 5 characters); Escrow, listing state, and settlement history update atomically.
- [ ] **G3-5 (Safety Report — `fileSafetyReport`)**:
  - Filing `immediate-physical-danger` immediately blocks contact (`contact_blocks`) and places active held Escrow into **Safety Hold** (`safety_hold: true`), blocking handover confirmation and payout.
  - Unreviewed reports do not restrict the reported member or alter their Trust Summary.
- [ ] **G3-6 (Safety Appeal — `appealSafetyFinding`)**:
  - After Admin 1 confirms a report (`is_restricted: true`), the restricted member sees only the redacted outcome on `/dashboard` and submits one Safety Appeal within 7 days.
  - Admin 1 is blocked from resolving the appeal; Admin 2 resolves it (`overturned` restores marketplace access, `upheld` keeps restriction).

## 3. Privacy Boundaries Checklist

- [ ] `firestore.rules` denies all direct client reads/writes on `payment_sessions`, `safety_reports`, `contact_blocks`, `orders`, `listings`, `photos`, and `seller_private_profiles`.
- [ ] Complaint evidence photos (`/api/photos?id=...`) are EXIF-stripped on upload and return `404` to any user other than the order's Buyer, Seller, or an Admin.
- [ ] Reported members never see the reporter's identity, description, or evidence label—only the category and Admin's redacted explanation.
- [ ] Sellers' exact Home Anchors and full payout account numbers never appear in orders, disputes, or Admin views.
