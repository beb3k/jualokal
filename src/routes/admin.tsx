import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatRupiah } from "@/format";
import { formatMemberTierLabel } from "@/trust";
import { getCurrentMember } from "@/utils/auth";
import { formatWibDateTime } from "@/handover-schedule";
import {
  adminResolveDispute,
  listAdminDisputes,
  listOpenAdminDisputeCases,
  type AdminDisputeItem,
} from "@/utils/orders";
import {
  adminResolveSafetyAppeal,
  adminReviewSafetyReport,
  listAdminSafetyReports,
  type AdminSafetyReportItem,
} from "@/utils/safety";
import {
  listPendingVerificationRequests,
  reviewVerificationRequest,
  type AdminPendingVerificationItem,
} from "@/utils/verification";

export const Route = createFileRoute("/admin")({
  beforeLoad: async () => {
    const member = await getCurrentMember();
    if (member === null) throw redirect({ to: "/login" });
    if (member.restricted || !member.isAdmin) throw redirect({ to: "/dashboard" });
    const [pendingResult, disputesResult, safetyResult, casesResult] = await Promise.all([
      listPendingVerificationRequests(),
      listAdminDisputes(),
      listAdminSafetyReports(),
      listOpenAdminDisputeCases(),
    ]);
    return {
      member,
      initialRequests: pendingResult.ok ? pendingResult.requests : [],
      initialCases: casesResult.ok ? casesResult.cases : [],
      initialDisputes: disputesResult.ok ? disputesResult.disputes : [],
      initialSafetyReports: safetyResult.ok ? safetyResult.reports : [],
      initialError: [pendingResult, disputesResult, safetyResult, casesResult].find(result => !result.ok)?.message ?? null,
    };
  },
  component: AdminPage,
});

function AdminPage() {
  const {
    member,
    initialRequests,
    initialDisputes,
    initialCases,
    initialSafetyReports,
    initialError,
  } = Route.useRouteContext();
  const [requests, setRequests] = useState<AdminPendingVerificationItem[]>(initialRequests);
  const [disputeCases, setDisputeCases] = useState(initialCases);
  const [disputes, setDisputes] = useState<AdminDisputeItem[]>(initialDisputes);
  const [safetyReports, setSafetyReports] = useState<AdminSafetyReportItem[]>(initialSafetyReports);
  const [rejectionReasons, setRejectionReasons] = useState<Record<string, string>>({});
  const [disputeReasons, setDisputeReasons] = useState<Record<string, string>>({});
  const [safetyReviewNotes, setSafetyReviewNotes] = useState<Record<string, string>>({});
  const [appealOutcomes, setAppealOutcomes] = useState<Record<string, string>>({});
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [busyReportId, setBusyReportId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(
    initialError ? { kind: "error", text: initialError } : null,
  );

  useEffect(() => setHydrated(true), []);

  const displayName = member.publicIdentityComplete
    ? [member.publicFirstName, member.publicLastInitial].filter(Boolean).join(" ")
    : member.email;

  async function refreshQueue() {
    setRefreshing(true);
    setNotice(null);
    try {
      const [verifyRes, disputeRes, safetyRes, casesResult] = await Promise.all([
        listPendingVerificationRequests(),
        listAdminDisputes(),
        listAdminSafetyReports(),
        listOpenAdminDisputeCases(),
      ]);
      if (!verifyRes.ok) {
        setNotice({ kind: "error", text: verifyRes.message });
        return;
      }
      setRequests(verifyRes.requests);
      if (disputeRes.ok) setDisputes(disputeRes.disputes);
      if (casesResult.ok) setDisputeCases(casesResult.cases);
      if (safetyRes.ok) setSafetyReports(safetyRes.reports);
    } catch {
      setNotice({ kind: "error", text: "Could not refresh the review queue." });
    } finally {
      setRefreshing(false);
    }
  }

  async function handleResolveDispute(
    item: AdminDisputeItem,
    decision: "refund_buyer" | "release_seller",
  ) {
    setNotice(null);
    const reason = (disputeReasons[item.orderId] ?? "").trim();
    if (reason.length < 5) {
      setNotice({
        kind: "error",
        text: "Provide a resolution reason (at least 5 characters).",
      });
      return;
    }

    setBusyOrderId(item.orderId);
    try {
      const result = await adminResolveDispute({
        data: { orderId: item.orderId, decision, reason },
      });
      if (!result.ok) {
        setNotice({ kind: "error", text: result.message });
        return;
      }
      setDisputes((current) => current.filter((entry) => entry.orderId !== item.orderId));
      setNotice({
        kind: "success",
        text:
          decision === "refund_buyer"
            ? `Dispute resolved for "${item.listingTitle}": Refunded Buyer.`
            : `Dispute resolved for "${item.listingTitle}": Released Escrow to Seller.`,
      });
    } catch {
      setNotice({ kind: "error", text: "Could not resolve dispute. Try again." });
    } finally {
      setBusyOrderId(null);
    }
  }

  async function handleReviewSafetyReport(
    item: AdminSafetyReportItem,
    outcome: "confirmed" | "dismissed",
  ) {
    setNotice(null);
    const redactedOutcome = (safetyReviewNotes[item.reportId] ?? "").trim();
    if (redactedOutcome.length < 5) {
      setNotice({
        kind: "error",
        text: "Provide a redacted explanation (at least 5 characters).",
      });
      return;
    }

    setBusyReportId(item.reportId);
    try {
      const result = await adminReviewSafetyReport({
        data: { reportId: item.reportId, outcome, redactedOutcome },
      });
      if (!result.ok) {
        setNotice({ kind: "error", text: result.message });
        return;
      }
      const safetyRes = await listAdminSafetyReports();
      if (safetyRes.ok) setSafetyReports(safetyRes.reports);
      const disputeRes = await listAdminDisputes();
      if (disputeRes.ok) setDisputes(disputeRes.disputes);
      setNotice({
        kind: "success",
        text:
          outcome === "confirmed"
            ? `Confirmed safety finding against ${item.reportedMemberPublicIdentity}.`
            : `Dismissed safety report and released any active Safety Hold.`,
      });
    } catch {
      setNotice({ kind: "error", text: "Could not review safety report." });
    } finally {
      setBusyReportId(null);
    }
  }

  async function handleResolveSafetyAppeal(
    item: AdminSafetyReportItem,
    outcome: "upheld" | "overturned",
  ) {
    setNotice(null);
    const writtenOutcome = (appealOutcomes[item.reportId] ?? "").trim();
    if (writtenOutcome.length < 5) {
      setNotice({
        kind: "error",
        text: "Provide a written appeal outcome (at least 5 characters).",
      });
      return;
    }

    setBusyReportId(item.reportId);
    try {
      const result = await adminResolveSafetyAppeal({
        data: { reportId: item.reportId, outcome, writtenOutcome },
      });
      if (!result.ok) {
        setNotice({ kind: "error", text: result.message });
        return;
      }
      const safetyRes = await listAdminSafetyReports();
      if (safetyRes.ok) setSafetyReports(safetyRes.reports);
      setNotice({
        kind: "success",
        text:
          outcome === "overturned"
            ? `Appeal overturned for ${item.reportedMemberPublicIdentity}; marketplace access restored.`
            : `Appeal upheld for ${item.reportedMemberPublicIdentity}; restriction remains active.`,
      });
    } catch {
      setNotice({ kind: "error", text: "Could not resolve safety appeal." });
    } finally {
      setBusyReportId(null);
    }
  }

  async function handleDecision(
    item: AdminPendingVerificationItem,
    decision: "approve" | "reject",
  ) {
    setNotice(null);
    const reason = (rejectionReasons[item.memberId] ?? "").trim();
    if (decision === "reject" && reason.length < 5) {
      setNotice({
        kind: "error",
        text: "Provide a short private rejection reason (at least 5 characters).",
      });
      return;
    }

    setBusyMemberId(item.memberId);
    try {
      const result = await reviewVerificationRequest({
        data: {
          memberId: item.memberId,
          decision,
          rejectionReason: decision === "reject" ? reason : null,
        },
      });
      if (!result.ok) {
        setNotice({ kind: "error", text: result.message });
        return;
      }

      setRequests((current) => current.filter((entry) => entry.memberId !== item.memberId));
      setNotice({
        kind: "success",
        text:
          decision === "approve"
            ? `Approved ${item.publicIdentity} — upgraded to ${formatMemberTierLabel(result.nextTier)}.`
            : `Rejected ${item.publicIdentity} with private feedback.`,
      });
    } catch {
      setNotice({ kind: "error", text: "Could not save review decision. Try again." });
    } finally {
      setBusyMemberId(null);
    }
  }

  return (
    <main aria-label="Admin console" className="min-h-svh bg-muted/40 p-4 sm:p-8">
      <div className="mx-auto grid max-w-3xl gap-6">
        <Card className="border-primary/10 shadow-xl shadow-primary/5">
          <CardHeader className="gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge className="w-fit">Protected Admin route</Badge>
              <div className="flex items-center gap-3">
                <Button
                  disabled={!hydrated || refreshing}
                  onClick={() => void refreshQueue()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {refreshing ? "Refreshing…" : "Refresh queue"}
                </Button>
                <Link className="text-sm font-medium text-primary hover:underline" to="/dashboard">
                  Back to dashboard
                </Link>
              </div>
            </div>
            <CardTitle className="font-serif text-3xl tracking-tight">
              Identity Verification Review Queue
            </CardTitle>
            <CardDescription>
              Signed in as Admin ({displayName}). Approve lightweight MVP requests to upgrade
              members to Verified Member, or reject with a private reason so they can resubmit.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {notice ? (
              <p
                className={
                  notice.kind === "error"
                    ? "rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
                    : "rounded-md border border-primary/20 bg-secondary/40 px-3 py-2 text-sm text-foreground"
                }
                role={notice.kind === "error" ? "alert" : "status"}
              >
                {notice.text}
              </p>
            ) : null}

            <section aria-label="Verification review queue" className="grid gap-4">
              {requests.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No pending verification requests.
                </p>
              ) : (
                requests.map((item) => {
                  const isBusy = busyMemberId === item.memberId;
                  const reasonValue = rejectionReasons[item.memberId] ?? "";
                  return (
                    <article
                      aria-label={`Verification request from ${item.publicIdentity}`}
                      className="grid gap-3 rounded-lg border bg-background p-4"
                      key={item.memberId}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h2 className="text-base font-semibold">{item.publicIdentity}</h2>
                        <span className="text-xs text-muted-foreground">Pending review</span>
                      </div>
                      <dl className="grid gap-1 text-sm">
                        <div>
                          <dt className="inline font-medium">Name confirmation: </dt>
                          <dd className="inline text-muted-foreground">{item.nameConfirmation}</dd>
                        </div>
                        <div>
                          <dt className="inline font-medium">Contact reference: </dt>
                          <dd className="inline text-muted-foreground">{item.contactReference}</dd>
                        </div>
                        {item.note ? (
                          <div>
                            <dt className="inline font-medium">Note: </dt>
                            <dd className="inline text-muted-foreground">{item.note}</dd>
                          </div>
                        ) : null}
                      </dl>

                      <div className="grid gap-2 pt-2">
                        <label
                          className="text-xs font-medium text-muted-foreground"
                          htmlFor={`reject-reason-${item.memberId}`}
                        >
                          Private rejection reason (required if rejecting)
                        </label>
                        <input
                          className="h-9 rounded-md border bg-background px-3 text-sm"
                          disabled={isBusy}
                          id={`reject-reason-${item.memberId}`}
                          maxLength={300}
                          onChange={(event) =>
                            setRejectionReasons((current) => ({
                              ...current,
                              [item.memberId]: event.target.value,
                            }))
                          }
                          placeholder="Short private explanation shown only to this member"
                          type="text"
                          value={reasonValue}
                        />
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          disabled={!hydrated || isBusy}
                          onClick={() => void handleDecision(item, "approve")}
                          size="sm"
                          type="button"
                        >
                          {isBusy ? "Saving…" : "Approve"}
                        </Button>
                        <Button
                          disabled={!hydrated || isBusy}
                          onClick={() => void handleDecision(item, "reject")}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          Reject
                        </Button>
                      </div>
                    </article>
                  );
                })
              )}
            </section>
          </CardContent>
        </Card>

        <Card className="border-primary/10 shadow-xl shadow-primary/5">
          <CardHeader className="gap-2">
            <CardTitle className="font-serif text-2xl tracking-tight">
              Dispute Mediation Queue ({disputes.length})
            </CardTitle>
            <CardDescription>
              Review contested claims, incomplete handovers, and evidence, then refund the Buyer or
              release Escrow to the Seller with a recorded reason.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <section aria-label="Dispute mediation queue" className="grid gap-4">
              {disputes.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No active disputes awaiting Admin mediation.
                </p>
              ) : (
                disputes.map((item) => {
                  const handoverCase = disputeCases.find(entry => entry.orderId === item.orderId);
                  const isBusy = busyOrderId === item.orderId;
                  const reasonValue = disputeReasons[item.orderId] ?? "";
                  return (
                    <article
                      aria-label={`Dispute for ${item.listingTitle}`}
                      className="grid gap-3 rounded-lg border bg-background p-4"
                      key={item.orderId}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h2 className="text-base font-semibold">
                          {item.listingTitle} · {formatRupiah(item.priceIdr)}
                        </h2>
                        <Badge>{item.safetyHold ? "Safety Hold" : item.status}</Badge>
                      </div>
                      <dl className="grid gap-1 text-sm">
                        <div>
                          <dt className="inline font-medium">Buyer / Seller: </dt>
                          <dd className="inline text-muted-foreground">
                            {item.buyerPublicIdentity} vs {item.sellerPublicIdentity}
                          </dd>
                        </div>
                        {item.midtransOrderId ? (
                          <div>
                            <dt className="inline font-medium">Midtrans Order ID: </dt>
                            <dd className="inline text-muted-foreground">
                              <code>{item.midtransOrderId}</code>
                            </dd>
                          </div>
                        ) : null}
                        <div>
                          <dt className="inline font-medium">Reason: </dt>
                          <dd className="inline text-muted-foreground">
                            {handoverCase ? "Incomplete handover" : item.disputeReason ?? "Material mismatch"}
                          </dd>
                        </div>
                        {handoverCase ? (
                          <div>
                            <dt className="inline font-medium">Handover case: </dt>
                            <dd className="inline text-muted-foreground">
                              {handoverCase.orderId} · Meeting #{handoverCase.meetingNumber} · Opened by {handoverCase.openedByRole} at {formatWibDateTime(handoverCase.openedAtMs)}
                              {" · "}{handoverCase.evidenceCount} preserved declarations
                              {handoverCase.note ? " · " + handoverCase.note : ""}
                            </dd>
                          </div>
                        ) : null}
                        {item.disputeNote ? (
                          <div>
                            <dt className="inline font-medium">Buyer note: </dt>
                            <dd className="inline text-muted-foreground">{item.disputeNote}</dd>
                          </div>
                        ) : null}
                      </dl>

                      {item.disputePhotoUrls.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {item.disputePhotoUrls.map((src, index) => (
                            <img
                              alt={`Dispute evidence ${index + 1}`}
                              className="h-24 w-24 rounded-md border object-cover"
                              key={src}
                              src={src}
                            />
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">No evidence photos attached.</p>
                      )}

                      {item.safetyHold ? (
                        <p className="text-xs font-medium text-destructive">
                          Active Safety Hold — resolve the Safety Report below first.
                        </p>
                      ) : (
                        <>
                          <div className="grid gap-2 pt-1">
                            <label
                              className="text-xs font-medium text-muted-foreground"
                              htmlFor={`dispute-resolve-${item.orderId}`}
                            >
                              Admin resolution reason (required)
                            </label>
                            <input
                              className="h-9 rounded-md border bg-background px-3 text-sm"
                              disabled={!hydrated || isBusy}
                              id={`dispute-resolve-${item.orderId}`}
                              maxLength={600}
                              onChange={(event) =>
                                setDisputeReasons((current) => ({
                                  ...current,
                                  [item.orderId]: event.target.value,
                                }))
                              }
                              placeholder="Explain why Escrow is refunded to Buyer or released to Seller"
                              type="text"
                              value={reasonValue}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              disabled={!hydrated || isBusy}
                              onClick={() => void handleResolveDispute(item, "refund_buyer")}
                              size="sm"
                              type="button"
                            >
                              {isBusy ? "Saving…" : "Refund Buyer"}
                            </Button>
                            <Button
                              disabled={!hydrated || isBusy}
                              onClick={() => void handleResolveDispute(item, "release_seller")}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              Release to Seller
                            </Button>
                          </div>
                        </>
                      )}
                    </article>
                  );
                })
              )}
            </section>
          </CardContent>
        </Card>

        <Card className="border-primary/10 shadow-xl shadow-primary/5">
          <CardHeader className="gap-2">
            <CardTitle className="font-serif text-2xl tracking-tight">
              Safety Reports & Appeals Queue ({safetyReports.length})
            </CardTitle>
            <CardDescription>
              Review pending Safety Reports (without leaking reporter details to the reported
              member) and resolve Safety Appeals using a different Admin reviewer.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <section aria-label="Safety reports and appeals queue" className="grid gap-4">
              {safetyReports.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No safety reports recorded.
                </p>
              ) : (
                safetyReports.map((item) => {
                  const isBusy = busyReportId === item.reportId;
                  const reviewNote = safetyReviewNotes[item.reportId] ?? "";
                  const appealOutcomeValue = appealOutcomes[item.reportId] ?? "";
                  const sameInitialReviewer = item.review?.reviewerId === member.id;
                  return (
                    <article
                      aria-label={`Safety report ${item.reportId}`}
                      className="grid gap-3 rounded-lg border bg-background p-4"
                      key={item.reportId}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h2 className="text-base font-semibold">
                          {item.category} · Reported: {item.reportedMemberPublicIdentity}
                        </h2>
                        <Badge>{item.status}</Badge>
                      </div>
                      <dl className="grid gap-1 text-sm">
                        <div>
                          <dt className="inline font-medium">Reporter (private): </dt>
                          <dd className="inline text-muted-foreground">
                            {item.reporterPublicIdentity}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline font-medium">Description: </dt>
                          <dd className="inline text-muted-foreground">{item.description}</dd>
                        </div>
                        {item.evidenceLabel ? (
                          <div>
                            <dt className="inline font-medium">Evidence label: </dt>
                            <dd className="inline text-muted-foreground">{item.evidenceLabel}</dd>
                          </div>
                        ) : null}
                        <div>
                          <dt className="inline font-medium">Safety Hold applied: </dt>
                          <dd className="inline text-muted-foreground">
                            {item.safetyHoldApplied ? "Yes (Escrow held)" : "No"}
                          </dd>
                        </div>
                      </dl>

                      {item.status === "pending" ? (
                        <>
                          <div className="grid gap-2">
                            <label
                              className="text-xs font-medium text-muted-foreground"
                              htmlFor={`safety-redacted-${item.reportId}`}
                            >
                              Redacted explanation (shown to reported member; do not include
                              reporter identity)
                            </label>
                            <input
                              className="h-9 rounded-md border bg-background px-3 text-sm"
                              disabled={!hydrated || isBusy}
                              id={`safety-redacted-${item.reportId}`}
                              maxLength={600}
                              onChange={(event) =>
                                setSafetyReviewNotes((current) => ({
                                  ...current,
                                  [item.reportId]: event.target.value,
                                }))
                              }
                              placeholder="Redacted written summary for the safety review"
                              type="text"
                              value={reviewNote}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              disabled={!hydrated || isBusy}
                              onClick={() => void handleReviewSafetyReport(item, "confirmed")}
                              size="sm"
                              type="button"
                            >
                              {isBusy ? "Saving…" : "Confirm Finding"}
                            </Button>
                            <Button
                              disabled={!hydrated || isBusy}
                              onClick={() => void handleReviewSafetyReport(item, "dismissed")}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              Dismiss Report
                            </Button>
                          </div>
                        </>
                      ) : null}

                      {item.appeal ? (
                        <div className="grid gap-2 rounded-md border bg-muted/30 p-3 text-sm">
                          <p>
                            <strong>Safety Appeal ({item.appeal.status}):</strong>{" "}
                            {item.appeal.response}
                          </p>
                          {item.appeal.status === "pending" ? (
                            sameInitialReviewer ? (
                              <p className="text-xs font-medium text-destructive">
                                You performed the initial review. A different Admin account must
                                resolve this appeal.
                              </p>
                            ) : (
                              <>
                                <label
                                  className="text-xs font-medium text-muted-foreground"
                                  htmlFor={`appeal-outcome-${item.reportId}`}
                                >
                                  Written appeal decision
                                </label>
                                <input
                                  className="h-9 rounded-md border bg-background px-3 text-sm"
                                  disabled={!hydrated || isBusy}
                                  id={`appeal-outcome-${item.reportId}`}
                                  maxLength={600}
                                  onChange={(event) =>
                                    setAppealOutcomes((current) => ({
                                      ...current,
                                      [item.reportId]: event.target.value,
                                    }))
                                  }
                                  placeholder="Written outcome provided to the member"
                                  type="text"
                                  value={appealOutcomeValue}
                                />
                                <div className="flex flex-wrap gap-2">
                                  <Button
                                    disabled={!hydrated || isBusy}
                                    onClick={() =>
                                      void handleResolveSafetyAppeal(item, "overturned")
                                    }
                                    size="sm"
                                    type="button"
                                  >
                                    Overturn Finding
                                  </Button>
                                  <Button
                                    disabled={!hydrated || isBusy}
                                    onClick={() =>
                                      void handleResolveSafetyAppeal(item, "upheld")
                                    }
                                    size="sm"
                                    type="button"
                                    variant="outline"
                                  >
                                    Uphold Finding
                                  </Button>
                                </div>
                              </>
                            )
                          ) : item.appeal.writtenOutcome ? (
                            <p className="text-xs text-muted-foreground">
                              Written outcome: {item.appeal.writtenOutcome}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </article>
                  );
                })
              )}
            </section>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
