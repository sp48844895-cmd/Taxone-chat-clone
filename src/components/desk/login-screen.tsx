"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { api } from "./api";

export function LoginScreen() {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center text-sm text-muted-foreground">Loading…</div>}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function signIn(nextEmail: string, nextPassword: string) {
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: nextEmail, password: nextPassword }),
      });
      const next = searchParams.get("next");
      router.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/inbox");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not sign in.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.15fr_0.85fr]">
      <section className="hidden flex-col justify-between bg-sidebar px-12 py-12 text-sidebar-foreground lg:flex">
        <div>
          <p className="font-display text-4xl">Practiq</p>
          <p className="mt-2 text-sm tracking-wide text-sidebar-primary uppercase">Client desk for CA firms</p>
        </div>
        <div className="max-w-md">
          <h1 className="font-display text-5xl leading-tight">The client already wrote on WhatsApp. The firm should see it once.</h1>
          <ul className="mt-8 space-y-4 text-sm text-sidebar-foreground/80">
            <li>One thread per client, with GSTIN and the notes the last person left.</li>
            <li>Outbound messages carry the staff member who sent them.</li>
            <li>Approved templates for the chase. Free-form replies while the 24-hour window is open.</li>
          </ul>
        </div>
        <p className="text-xs text-sidebar-foreground/60">Phase 1 keeps reminders, file storage, tasks, Excel mapping, and Tally as explicit next steps.</p>
      </section>
      <section className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <p className="font-display text-4xl lg:hidden">Practiq</p>
          <h2 className="font-display text-3xl">Sign in</h2>
          <p className="mt-2 text-sm text-muted-foreground">Use the login your admin gave you.</p>
          <form
            className="mt-6 grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void signIn(email, password);
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="email">Email or WhatsApp number</Label>
              <Input
                id="email"
                type="text"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="h-10"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="h-10"
              />
            </div>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <Button type="submit" className="h-10" disabled={pending}>
              {pending ? "Signing in…" : "Open the desk"}
            </Button>
          </form>
          <p className="mt-6 text-sm text-muted-foreground">
            New firm? <Link href="/register" className="text-primary underline-offset-4 hover:underline">Create a workspace</Link>
          </p>
        </div>
      </section>
    </div>
  );
}
