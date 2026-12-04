import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { registerWithEmail, signInWithGoogle } from "@/utils/firebase-browser";

export type RegistrationMode = "buy" | "sell";

export function RegisterForm({ mode }: { mode?: RegistrationMode }) {
  const [error, setError] = useState<string | null>(null);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const isSellMode = mode === "sell";
  const dashboardHref =
    mode === "sell"
      ? "/dashboard?mode=sell"
      : mode === "buy"
        ? "/dashboard?mode=buy"
        : "/dashboard";

  useEffect(() => setHydrated(true), []);

  async function submitGoogleRegistration() {
    setError(null);
    setGoogleSubmitting(true);

    try {
      const result = await signInWithGoogle();
      if (result.status === "error") {
        setError(result.message);
        return;
      }

      window.location.assign(dashboardHref);
    } catch {
      setError("Google sign-in is temporarily unavailable. Try again.");
    } finally {
      setGoogleSubmitting(false);
    }
  }

  async function submitRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const form = new FormData(event.currentTarget);
    const email = form.get("email");
    const password = form.get("password");
    const passwordConfirmation = form.get("password-confirmation");

    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      typeof passwordConfirmation !== "string"
    ) {
      setError("Email and password are required.");
      return;
    }

    if (password !== passwordConfirmation) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);

    try {
      const result = await registerWithEmail(email, password);
      if (result.status === "error") {
        setError(result.message);
        return;
      }

      window.location.assign(dashboardHref);
    } catch {
      setError("Registration is temporarily unavailable. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="w-full border-primary/10 shadow-xl shadow-primary/5">
      <CardHeader>
        <CardTitle className="font-serif text-2xl tracking-tight">Create your account</CardTitle>
        <CardDescription>
          {isSellMode
            ? "Create your account first. Next, set your Public Identity and activate selling as a Basic Member."
            : "Create your account, then set your Public Identity to enter immediately as a Basic Member."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button
          className="w-full"
          disabled={!hydrated || googleSubmitting || submitting}
          onClick={submitGoogleRegistration}
          type="button"
          variant="outline"
        >
          <span aria-hidden="true" className="font-bold text-[#4285f4]">
            G
          </span>
          {googleSubmitting ? "Opening Google…" : "Continue with Google"}
        </Button>
        <div className="my-5 flex items-center gap-3" role="separator">
          <span className="h-px flex-1 bg-border" />
          <span className="text-xs text-muted-foreground">or use email</span>
          <span className="h-px flex-1 bg-border" />
        </div>
        <div className="grid gap-6">
          <form className="grid gap-5" onSubmit={submitRegistration}>
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input
                autoComplete="email"
                id="email"
                name="email"
                placeholder="you@example.com"
                required
                type="email"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                autoComplete="new-password"
                id="password"
                minLength={8}
                name="password"
                required
                type="password"
              />
              <p className="text-xs text-muted-foreground">
                Use at least 8 characters.
              </p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password-confirmation">Confirm password</Label>
              <Input
                autoComplete="new-password"
                id="password-confirmation"
                minLength={8}
                name="password-confirmation"
                required
                type="password"
              />
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              Public Identity setup happens on the next step. Optional Identity Verification is
              available later. Never upload identity documents, selfies, or biometrics here.
            </p>
            {error === null ? null : (
              <p
                aria-live="polite"
                className="text-sm text-destructive"
                role="alert"
              >
                {error}
              </p>
            )}
            <Button
              className="w-full"
              disabled={!hydrated || googleSubmitting || submitting}
              type="submit"
            >
              {submitting ? "Creating account…" : "Create account"}
            </Button>
          </form>
          <p className="text-center text-sm text-muted-foreground">
            Already have an account?{" "}
            <Link
              className="font-medium text-primary hover:underline"
              to="/login"
            >
              Sign in
            </Link>
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
