import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatRupiah } from "@/format";
import { formatWibDateTime } from "@/handover-schedule";
import type { AdminDisputeCaseSummary } from "@/handover-resolution";
import { formatMemberTierLabel } from "@/trust";
import { getCurrentMember } from "@/utils/auth";
import { listOpenAdminDisputeCases } from "@/utils/orders";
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
    const [pendingResult, casesResult] = await Promise.all([
      listPendingVerificationRequests(),
      listOpenAdminDisputeCases(),
    ]);
    return {
      member,
      initialRequests: pendingResult.ok ? pendingResult.requests : [],
      initialCases: casesResult.ok ? casesResult.cases : [],
      initialError: pendingResult.ok
        ? casesResult.ok
          ? null
          : casesResult.message
        : pendingResult.message,
    };
  },
  component: AdminPage,
});

function AdminPage() {
  const { member, initialRequests, initialCases, initialError } = Route.useRouteContext();
  const [requests, setRequests] = useState<AdminPendingVerificationItem[]>(initialRequests);
  const [disputeCases, setDisputeCases] = useState<AdminDisputeCaseSummary[]>(initialCases);
  const [rejectionReasons, setRejectionReasons] = useState<Record<string, string>>({});
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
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
      const [result, casesResult] = await Promise.all([
        listPendingVerificationRequests(),
        listOpenAdminDisputeCases(),
      ]);
      if (!result.ok) {
        setNotice({ kind: "error", text: result.message });
        return;
      }
      setRequests(result.requests);
      if (casesResult.ok) {
        setDisputeCases(casesResult.cases);
      }
    } catch {
      setNotice({ kind: "error", text: "Could not refresh the review queue." });
    } finally {
      setRefreshing(false);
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge className="w-fit">Group 3 Admin Handoff</Badge>
              <span className="text-xs text-muted-foreground">
                {disputeCases.length} open case{disputeCases.length === 1 ? "" : "s"}
              </span>
            </div>
            <CardTitle className="text-xl">Open Incomplete-Handover Dispute Cases</CardTitle>
            <CardDescription>
              Cases opened by Buyer or Seller after an incomplete handover. Simulated Escrow
              remains held until Admin resolution — opening or retrying never settles a case.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {disputeCases.length === 0 ? (
              <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                No open incomplete-handover dispute cases awaiting Admin resolution.
              </p>
            ) : (
              disputeCases.map((item) => (
                <article
                  aria-label={`Dispute case for ${item.listingTitle}`}
                  className="grid gap-2 rounded-lg border bg-background p-4"
                  key={item.caseId}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-base font-semibold">{item.listingTitle}</h2>
                    <Badge>Escrow Held · Open for Admin</Badge>
                  </div>
                  <dl className="grid gap-1 text-sm">
                    <div>
                      <dt className="inline font-medium">Order ID: </dt>
                      <dd className="inline text-muted-foreground">{item.orderId}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">Amount: </dt>
                      <dd className="inline text-muted-foreground">
                        {formatRupiah(item.priceIdr)}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">Participants: </dt>
                      <dd className="inline text-muted-foreground">
                        Buyer {item.buyerName} · Seller {item.sellerName}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">Opened by: </dt>
                      <dd className="inline text-muted-foreground">
                        {item.openedByRole === "seller" ? "Seller" : "Buyer"} at{" "}
                        {formatWibDateTime(item.openedAtMs)} (Meeting #{item.meetingNumber} ·{" "}
                        {item.evidenceCount} preserved declaration
                        {item.evidenceCount === 1 ? "" : "s"})
                      </dd>
                    </div>
                    {item.note ? (
                      <div>
                        <dt className="inline font-medium">Note: </dt>
                        <dd className="inline text-muted-foreground">{item.note}</dd>
                      </div>
                    ) : null}
                  </dl>
                </article>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
