import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChevronDown, ShieldCheck } from "lucide-react";
import { useState } from "react";

import { getBuyerTierLabel } from "@/buyer-domain";
import { MessagesLink } from "@/components/messages-link";
import VerifiedMemberExperience from "@/VerifiedMemberExperience";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  completeSimulatedIdentityVerification,
  getCurrentMember,
  signOut,
} from "@/utils/auth";
import { getMyOrders } from "@/utils/buyer";
import { getSellerListings } from "@/utils/seller";

export const Route = createFileRoute("/dashboard")({
  validateSearch: (search: Record<string, unknown>): { mode?: "buy" | "sell" | "messages" } => ({
    mode: search.mode === "sell" || search.mode === "buy" || search.mode === "messages" ? search.mode : undefined,
  }),
  beforeLoad: async () => {
    const member = await getCurrentMember();
    if (member === null) throw redirect({ to: "/login" });
    const [initialListings, initialOrders] = member.identityVerified
      ? await Promise.all([
          member.seller.sellerActivated ? getSellerListings() : Promise.resolve([]),
          getMyOrders(),
        ])
      : [[], []];
    return { member, initialListings, initialOrders };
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
  const { member, initialListings, initialOrders } = Route.useRouteContext();
  const { mode } = Route.useSearch();

  if (member.restricted) return <RestrictedMemberStage />;
  if (!member.identityVerified && mode !== "buy" && mode !== "messages") return <OnboardingStage mode={mode} />;

  const publicIdentity = [member.publicFirstName, member.publicLastInitial]
    .filter((namePart) => namePart !== null)
    .join(" ");

  return (
    <VerifiedMemberExperience
      buyerTier={getBuyerTierLabel(member.buyerTier)}
      differentPartnerCount={member.transactionPartnerCount}
      initialListings={initialListings}
      initialMode={mode === "messages" ? undefined : mode}
      showInbox={mode === "messages"}
      needsOnboarding={!member.identityVerified}
      initialOrders={initialOrders}
      initialSeller={member.seller}
      initialSellerActivationOpen={mode === "sell" && !member.seller.sellerActivated}
      onExit={endAuthenticatedSession}
      profilePictureAdded={member.profilePicturePath !== null}
      publicIdentity={publicIdentity || "Basic Member"}
      successfulHandoverCount={member.successfulHandoverCount}
    />
  );
}

function RestrictedMemberStage() {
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
            this account is restricted. No private enforcement details are shown here.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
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
    title: "Aturan sebagai Seller",
    rules: [
      "Unggah foto asli, jelaskan kondisi barang secara jujur, dan patuhi kuota barang aktif sesuai tier.",
      "Atur titik lokasi (Home Anchor) secara akurat; lokasi asli Anda tetap dirahasiakan dari pembeli.",
      "Respons chat pesanan dengan jelas dan sepakati titik temu COD di tempat umum yang aman.",
    ],
  },
  {
    id: "buyer-rules",
    mode: "buy" as const,
    title: "Aturan sebagai Buyer",
    rules: [
      "Buat pesanan hanya jika siap bertransaksi dan bertemu di area jangkauan COD yang disepakati (hindari batal sepihak).",
      "Periksa kondisi barang secara langsung saat serah terima sebelum mengonfirmasi pesanan selesai.",
      "Gunakan fitur chat dan komplain/refund secara jujur jika barang tidak sesuai deskripsi.",
    ],
  },
] as const;

function OnboardingStage({ mode }: { mode?: "buy" | "sell" }) {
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

  const subtitleText =
    mode === "buy"
      ? "Nama ini akan ditampilkan di profil Anda dan chat pesanan dengan penjual."
      : "Nama ini akan ditampilkan di Seller Workspace, peta, dan chat pesanan.";

  const agreementLabel =
    mode === "sell"
      ? "Saya telah membaca dan menyetujui aturan sebagai Seller di Jualokal."
      : mode === "buy"
        ? "Saya telah membaca dan menyetujui aturan sebagai Buyer di Jualokal."
        : "Saya telah membaca dan menyetujui aturan sebagai Seller dan Buyer di Jualokal.";

  function toggleRuleSection(sectionId: string) {
    setOpenSections((current) => ({
      ...current,
      [sectionId]: !current[sectionId],
    }));
  }

  async function finishVerification() {
    setError(null);
    setSubmitting(true);

    try {
      const result = await completeSimulatedIdentityVerification({
        data: { publicFirstName, publicLastName },
      });
      if (result.status === "verified") {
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
          ? "Sesi login berakhir. Silakan masuk kembali untuk melengkapi profil."
          : "Profil gagal disimpan. Silakan periksa data Anda lalu coba lagi.",
      );
    } catch {
      setError("Layanan penyimpanan profil sedang tidak tersedia. Coba lagi.");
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
            <CardTitle className="font-serif text-3xl tracking-tight">
              Lengkapi Profil Anda
            </CardTitle>
            <CardDescription className="mt-2 text-sm leading-6">
              {subtitleText}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-6">
          <a className="underline" href="/dashboard?mode=buy">Browse nearby listings</a>
          <MessagesLink />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="public-first-name">
                Nama Depan
              </label>
              <input
                autoComplete="given-name"
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="public-first-name"
                maxLength={50}
                onChange={(event) => setPublicFirstName(event.target.value)}
                placeholder="Contoh: Rani"
                required
                value={publicFirstName}
              />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="public-last-name">
                Nama Belakang (opsional)
              </label>
              <input
                autoComplete="family-name"
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="public-last-name"
                maxLength={100}
                onChange={(event) => setPublicLastName(event.target.value)}
                placeholder="Contoh: Wijaya"
                value={publicLastName}
              />
            </div>
            <p className="text-xs leading-5 text-muted-foreground sm:col-span-2">
              Anggota lain hanya melihat nama depan dan inisial nama belakang Anda (jika diisi)
              untuk menjaga privasi.
            </p>
          </div>

          <section aria-label="Aturan Komunitas Jualokal" className="grid gap-2.5">
            <p className="text-sm font-semibold text-foreground">Aturan Komunitas</p>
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
            <span>{agreementLabel}</span>
          </label>
          {error === null ? null : (
            <p aria-live="polite" className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button
            disabled={!acknowledged || publicFirstName.trim() === "" || submitting}
            onClick={finishVerification}
            size="lg"
          >
            {submitting ? "Menyimpan profil…" : "Simpan Profil & Lanjutkan"}
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
