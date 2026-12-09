import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChevronDown, ShieldCheck } from "@/components/ui/animated-icons";
import { useState } from "react";

import VerifiedMemberExperience from "@/VerifiedMemberExperience";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentMember, savePublicIdentity, signOut } from "@/utils/auth";
import { getMyOrders } from "@/utils/buyer";
import {
  appealSafetyFinding,
  getMySafetyFindings,
  type RedactedSafetyFindingView,
} from "@/utils/safety";
import { getSellerListings } from "@/utils/seller";
import { getMyVerificationRequest } from "@/utils/verification";

type DashboardSearchMode = "buy" | "buyer" | "sell" | "seller" | "orders" | "messages";

export const Route = createFileRoute("/dashboard")({
  validateSearch: (search: Record<string, unknown>): { mode?: DashboardSearchMode } => ({
    mode:
      search.mode === "sell" ||
      search.mode === "seller" ||
      search.mode === "buy" ||
      search.mode === "buyer" ||
      search.mode === "orders" ||
      search.mode === "messages"
        ? search.mode
        : undefined,
  }),
  beforeLoad: async () => {
    const member = await getCurrentMember();
    if (member === null) throw redirect({ to: "/login" });
    if (member.restricted) {
      const initialSafetyFindings = await getMySafetyFindings();
      return {
        member,
        initialListings: [],
        initialOrders: [],
        initialVerificationRequest: null,
        initialSafetyFindings,
      };
    }
    const [initialListings, initialOrders, initialVerificationRequest] =
      member.publicIdentityComplete
        ? await Promise.all([
            member.seller.sellerActivated ? getSellerListings() : Promise.resolve([]),
            getMyOrders(),
            getMyVerificationRequest(),
          ])
        : [[], [], null];
    return {
      member,
      initialListings,
      initialOrders,
      initialVerificationRequest,
      initialSafetyFindings: [] as RedactedSafetyFindingView[],
    };
  },
  component: DashboardPage,
});

async function endAuthenticatedSession() {
  try {
    const result = await signOut();
    if (!result.ok) return false;
    window.location.assign("/login");
    return true;
  } catch {
    return false;
  }
}

function DashboardPage() {
  const {
    member,
    initialListings,
    initialOrders,
    initialVerificationRequest,
    initialSafetyFindings,
  } = Route.useRouteContext();
  const { mode } = Route.useSearch();

  const normalizedMode =
    mode === "seller" || mode === "sell"
      ? "sell"
      : mode === "buyer" || mode === "buy"
        ? "buy"
        : mode === "orders"
          ? "orders"
          : undefined;

  if (member.restricted) {
    return <RestrictedMemberStage initialSafetyFindings={initialSafetyFindings} />;
  }
  if (!member.publicIdentityComplete) {
    return (
      <PublicIdentitySetupStage
        mode={normalizedMode === "buy" || normalizedMode === "sell" ? normalizedMode : undefined}
      />
    );
  }

  const publicIdentity = [member.publicFirstName, member.publicLastInitial]
    .filter((namePart) => namePart !== null)
    .join(" ");

  return (
    <VerifiedMemberExperience
      activeStrikeCount={member.activeStrikeCount}
      differentPartnerCount={member.transactionPartnerCount}
      hasTierBlocker={member.hasTierBlocker}
      identityVerified={member.identityVerified}
      initialListings={initialListings}
      initialMode={normalizedMode}
      showInbox={mode === "messages"}
      needsOnboarding={false}
      initialOrders={initialOrders}
      initialSeller={member.seller}
      initialSellerActivationOpen={normalizedMode === "sell" && !member.seller.sellerActivated}
      initialVerificationRequest={initialVerificationRequest}
      isAdmin={member.isAdmin}
      memberTier={member.memberTier}
      onExit={endAuthenticatedSession}
      profilePictureAdded={member.profilePicturePath !== null}
      publicIdentity={publicIdentity}
      qualifyingPartnerCount={member.qualifyingPartnerCount}
      successfulHandoverCount={member.successfulHandoverCount}
    />
  );
}

function RestrictedMemberStage({
  initialSafetyFindings,
}: {
  initialSafetyFindings: RedactedSafetyFindingView[];
}) {
  const [findings, setFindings] = useState<RedactedSafetyFindingView[]>(initialSafetyFindings);
  const [appealDrafts, setAppealDrafts] = useState<Record<string, string>>({});
  const [submittingAppealId, setSubmittingAppealId] = useState<string | null>(null);
  const [appealNotice, setAppealNotice] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSignOutError(null);
    setSigningOut(true);
    const completed = await endAuthenticatedSession();
    if (!completed) {
      setSignOutError("Sign out failed. Your session remains active; try again.");
      setSigningOut(false);
    }
  }

  async function handleSubmitAppeal(reportId: string) {
    const response = (appealDrafts[reportId] ?? "").trim();
    if (response.length < 5) {
      setAppealNotice({
        kind: "error",
        text: "Tulis alasan banding minimal 5 karakter.",
      });
      return;
    }
    setAppealNotice(null);
    setSubmittingAppealId(reportId);
    try {
      const result = await appealSafetyFinding({ data: { reportId, response } });
      if (!result.ok) {
        setAppealNotice({ kind: "error", text: result.message });
        return;
      }
      setFindings((current) =>
        current.map((item) => (item.reportId === reportId ? result.finding : item)),
      );
      setAppealNotice({
        kind: "success",
        text: "Banding keamanan berhasil dikirim dan menunggu peninjauan Admin lain.",
      });
    } catch {
      setAppealNotice({
        kind: "error",
        text: "Gagal mengirim banding keamanan. Coba lagi.",
      });
    } finally {
      setSubmittingAppealId(null);
    }
  }

  return (
    <main aria-label="Marketplace unavailable" className="grid min-h-svh place-items-center bg-muted/40 p-4 sm:p-6">
      <Card className="w-full max-w-xl border-primary/10 shadow-xl shadow-primary/5">
        <CardHeader className="gap-4">
          <Badge className="w-fit">Marketplace access unavailable</Badge>
          <CardTitle className="font-serif text-3xl tracking-tight">
            This account cannot enter the marketplace.
          </CardTitle>
          <CardDescription className="text-sm leading-6">
            Marketplace listings, member activity, and transaction controls remain hidden while
            this account is restricted. Reporter identities and private report details remain
            hidden.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {appealNotice ? (
            <p
              className={
                appealNotice.kind === "error"
                  ? "text-sm text-destructive"
                  : "text-sm text-primary"
              }
              role={appealNotice.kind === "error" ? "alert" : "status"}
            >
              {appealNotice.text}
            </p>
          ) : null}

          {findings.map((finding) => (
            <section
              aria-label="Safety finding and appeal"
              className="grid gap-3 rounded-lg border bg-background p-4 text-sm"
              key={finding.reportId}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong>Confirmed Safety Finding ({finding.category})</strong>
                <Badge>{finding.status}</Badge>
              </div>
              <p className="text-muted-foreground">
                Redacted explanation: {finding.redactedOutcome}
              </p>
              {finding.appeal ? (
                <div className="grid gap-1 rounded-md bg-muted/40 p-3">
                  <p>
                    <strong>Appeal status:</strong> {finding.appeal.status}
                  </p>
                  <p className="text-muted-foreground">Your response: {finding.appeal.response}</p>
                  {finding.appeal.writtenOutcome ? (
                    <p>
                      <strong>Written outcome:</strong> {finding.appeal.writtenOutcome}
                    </p>
                  ) : null}
                </div>
              ) : finding.canAppeal ? (
                <div className="grid gap-2">
                  <label className="text-xs font-medium" htmlFor={`appeal-${finding.reportId}`}>
                    Submit one Safety Appeal (within 7 days)
                  </label>
                  <textarea
                    className="rounded-md border bg-background p-2 text-sm"
                    disabled={submittingAppealId === finding.reportId}
                    id={`appeal-${finding.reportId}`}
                    maxLength={1000}
                    onChange={(event) =>
                      setAppealDrafts((current) => ({
                        ...current,
                        [finding.reportId]: event.target.value,
                      }))
                    }
                    placeholder="Explain why this safety finding should be reconsidered"
                    rows={3}
                    value={appealDrafts[finding.reportId] ?? ""}
                  />
                  <Button
                    disabled={submittingAppealId === finding.reportId}
                    onClick={() => void handleSubmitAppeal(finding.reportId)}
                    size="sm"
                    type="button"
                  >
                    {submittingAppealId === finding.reportId
                      ? "Submitting appeal…"
                      : "Submit Safety Appeal"}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  The 7-day appeal window has closed.
                </p>
              )}
            </section>
          ))}

          {signOutError ? <p role="alert">{signOutError}</p> : null}
          <Button disabled={signingOut} onClick={handleSignOut}>
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}

const COMMUNITY_RULE_SECTIONS = [
  {
    id: "seller-rules",
    mode: "sell" as const,
    title: "Seller rules",
    rules: [
      "Upload genuine item photos, disclose known defects honestly, and follow your Member Tier active listing limit.",
      "Keep your private Home Anchor accurate; buyers never see your exact Home Anchor.",
      "Keep communication inside Jualokal and hand over items at a public Handover Point within your 2 km convenience zone.",
    ],
  },
  {
    id: "buyer-rules",
    mode: "buy" as const,
    title: "Buyer rules",
    rules: [
      "Only start checkout when you are ready to meet nearby for an in-person handover.",
      "Inspect the item against the Purchase Snapshot at handover before confirming receipt.",
      "Keep all communication and payments in-app; off-platform arrangements are prohibited.",
    ],
  },
] as const;

function PublicIdentitySetupStage({ mode }: { mode?: "buy" | "sell" }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const [publicFirstName, setPublicFirstName] = useState("");
  const [publicLastName, setPublicLastName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const visibleRuleSections =
    mode === "sell"
      ? COMMUNITY_RULE_SECTIONS.filter((section) => section.mode === "sell")
      : mode === "buy"
        ? COMMUNITY_RULE_SECTIONS.filter((section) => section.mode === "buy")
        : COMMUNITY_RULE_SECTIONS;

  const trimmedFirst = publicFirstName.trim();
  const trimmedLast = publicLastName.trim();
  const publicPreview = trimmedFirst
    ? trimmedLast
      ? `${trimmedFirst} ${trimmedLast.charAt(0).toUpperCase()}`
      : trimmedFirst
    : null;

  function toggleRuleSection(sectionId: string) {
    setOpenSections((current) => ({
      ...current,
      [sectionId]: !current[sectionId],
    }));
  }

  async function finishPublicIdentitySetup() {
    setError(null);
    setSubmitting(true);

    try {
      const result = await savePublicIdentity({
        data: { publicFirstName, publicLastName },
      });
      if (result.status === "saved") {
        window.location.assign(
          mode === "sell"
            ? "/dashboard?mode=sell"
            : mode === "buy"
              ? "/dashboard?mode=buy"
              : "/dashboard",
        );
        return;
      }

      setError(
        result.status === "authentication-required"
          ? "Your session expired. Sign in again to save your Public Identity."
          : "Could not save your Public Identity. Check your details and try again.",
      );
    } catch {
      setError("Profile setup is temporarily unavailable. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="grid min-h-svh place-items-center bg-muted/40 p-4 sm:p-6">
      <Card className="w-full max-w-2xl border-primary/10 shadow-xl shadow-primary/5">
        <CardHeader className="gap-4">
          <div className="grid size-12 place-items-center rounded-xl bg-secondary text-primary">
            <ShieldCheck className="size-6" />
          </div>
          <div>
            <Badge className="mb-2 w-fit">
              Step 1 · Basic Member entry
            </Badge>
            <CardTitle className="font-serif text-3xl tracking-tight">
              Set your Public Identity
            </CardTitle>
            <CardDescription className="mt-2 text-sm leading-6">
              Choose the name shown to other members. You will enter the marketplace immediately
              as a Basic Member (up to 1 active purchase and 2 active listings after Seller
              Activation).
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="public-first-name">
                First name
              </label>
              <input
                autoComplete="given-name"
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="public-first-name"
                maxLength={50}
                onChange={(event) => setPublicFirstName(event.target.value)}
                placeholder="e.g. Rani"
                required
                value={publicFirstName}
              />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="public-last-name">
                Last name (optional)
              </label>
              <input
                autoComplete="family-name"
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="public-last-name"
                maxLength={100}
                onChange={(event) => setPublicLastName(event.target.value)}
                placeholder="Leave blank if you use a single name"
                value={publicLastName}
              />
            </div>
            <p className="text-xs leading-5 text-muted-foreground sm:col-span-2">
              Other members see only your first name and last initial (or your single name). Your
              full last name is discarded immediately and never stored.
            </p>
            {publicPreview ? (
              <p className="rounded-md border border-primary/15 bg-secondary/40 px-3 py-2 text-xs text-foreground sm:col-span-2">
                Visible to other members as: <strong>{publicPreview}</strong>
              </p>
            ) : null}
          </div>

          <section aria-label="Jualokal community rules" className="grid gap-2.5">
            <p className="text-sm font-semibold text-foreground">Community rules</p>
            {visibleRuleSections.map((section) => {
              const isOpen = Boolean(openSections[section.id]);
              return (
                <div
                  className="overflow-hidden rounded-lg border border-primary/15 bg-background transition-colors"
                  key={section.id}
                >
                  <button
                    aria-controls={`${section.id}-content`}
                    aria-expanded={isOpen}
                    className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    onClick={() => toggleRuleSection(section.id)}
                    type="button"
                  >
                    <span>{section.title}</span>
                    <ChevronDown
                      aria-hidden="true"
                      className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 ${
                        isOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {isOpen ? (
                    <div
                      className="border-t border-primary/10 bg-muted/25 px-4 py-3"
                      id={`${section.id}-content`}
                    >
                      <ol className="grid list-decimal gap-2 pl-5 text-sm leading-6 text-muted-foreground">
                        {section.rules.map((rule) => (
                          <li key={rule}>{rule}</li>
                        ))}
                      </ol>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </section>

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-primary/15 bg-background p-4 text-sm leading-6 transition-colors hover:bg-muted/40">
            <input
              checked={acknowledged}
              className="mt-1 size-4 accent-primary"
              onChange={(event) => setAcknowledged(event.target.checked)}
              type="checkbox"
            />
            <span>I have read and agree to Jualokal's community and handover rules.</span>
          </label>
          {error === null ? null : (
            <p aria-live="polite" className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button
            disabled={!acknowledged || trimmedFirst === "" || submitting}
            onClick={finishPublicIdentitySetup}
            size="lg"
          >
            {submitting ? "Saving Public Identity…" : "Save Public Identity & enter marketplace"}
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
