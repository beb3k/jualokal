import { createFileRoute, Link, redirect } from "@tanstack/react-router";

import { JualokalLogo } from "@/components/jualokal-logo";
import { RegisterForm, type RegistrationMode } from "@/components/register-form";
import { getCurrentMember } from "@/utils/auth";

export const Route = createFileRoute("/register")({
  head: () => ({
    meta: [{ title: "Register · Jualokal" }],
  }),
  validateSearch: (search: Record<string, unknown>): { mode?: RegistrationMode } => ({
    mode: search.mode === "sell" ? "sell" : search.mode === "buy" ? "buy" : undefined,
  }),
  beforeLoad: async () => {
    const member = await getCurrentMember();
    if (member !== null) throw redirect({ to: "/dashboard" });
  },
  component: RegisterPage,
});

function RegisterPage() {
  const { mode } = Route.useSearch();

  return (
    <main className="grid min-h-svh bg-background lg:grid-cols-2">
      <section className="flex flex-col p-6 sm:p-10">
        <Link aria-label="Jualokal home" className="brand" to="/">
          <JualokalLogo decorative />
        </Link>
        <div className="mx-auto flex w-full max-w-sm flex-1 items-center py-12">
          <RegisterForm mode={mode} />
        </div>
        <p className="text-center text-xs text-muted-foreground">
          Marketplace access stays private to registered members with a saved Public Identity.
        </p>
      </section>
      <aside className="relative hidden overflow-hidden bg-primary p-12 text-primary-foreground lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-24 -top-24 size-96 rounded-full border border-white/15" />
        <div className="absolute -right-4 top-16 size-56 rounded-full border border-dashed border-white/20" />
        <p className="relative text-sm font-semibold uppercase tracking-[0.2em] text-white/60">
          JUALOKAL MEMBERSHIP
        </p>
        <blockquote className="relative max-w-lg font-serif text-4xl leading-tight tracking-tight">
          “Buy and sell nearby with neighbours you can trust.”
        </blockquote>
        <p className="relative max-w-md text-sm leading-6 text-white/65">
          Start with one member account. Browse nearby listings or activate selling anytime from
          the same dashboard.
        </p>
      </aside>
    </main>
  );
}
