import { createFileRoute, Link, redirect } from "@tanstack/react-router";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentMember } from "@/utils/auth";

export const Route = createFileRoute("/admin")({
  beforeLoad: async () => {
    const member = await getCurrentMember();
    if (member === null) throw redirect({ to: "/login" });
    if (member.restricted || !member.isAdmin) throw redirect({ to: "/dashboard" });
    return { member };
  },
  component: AdminPage,
});

function AdminPage() {
  const { member } = Route.useRouteContext();
  const displayName = member.publicIdentityComplete
    ? [member.publicFirstName, member.publicLastInitial].filter(Boolean).join(" ")
    : member.email;

  return (
    <main aria-label="Admin console" className="grid min-h-svh place-items-center bg-muted/40 p-4 sm:p-6">
      <Card className="w-full max-w-2xl border-primary/10 shadow-xl shadow-primary/5">
        <CardHeader className="gap-3">
          <Badge className="w-fit">Protected Admin route</Badge>
          <CardTitle className="font-serif text-3xl tracking-tight">Admin Console</CardTitle>
          <CardDescription>
            Signed in as {displayName}. Review queues for Identity Verification requests and
            moderation actions live here.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link className="text-sm font-medium text-primary hover:underline" to="/dashboard">
            Return to member dashboard
          </Link>
        </CardContent>
      </Card>
    </main>
  );
}
