"use client";

import { CheckCircle2, Eye, EyeOff, Lock, MessageCircle, Moon, Sun, User, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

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
  const [show, setShow] = useState(false);
  const [dark, setDark] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDark(document.documentElement.classList.contains("dark")), 0);
    return () => window.clearTimeout(timer);
  }, []);

  function toggleDark() {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    window.localStorage.setItem("practiq-theme", next ? "dark" : "light");
    setDark(next);
  }

  async function signIn(nextEmail: string, nextPassword: string) {
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: nextEmail, password: nextPassword }),
      });
      const next = searchParams.get("next");
      router.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not sign in.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid min-h-dvh bg-background lg:grid-cols-[1.1fr_0.9fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-primary-container p-12 text-white lg:flex">
        <div className="flex items-center gap-3">
          <span className="grid size-10 place-items-center rounded-lg bg-white/15"><Wallet className="size-5" /></span>
          <p className="font-display text-3xl font-bold">Practiq</p>
        </div>
        <div className="max-w-lg">
          <h1 className="font-display text-5xl leading-[1.08] font-bold">Accounting at the speed of a WhatsApp message.</h1>
          <p className="mt-5 text-base text-white/80">
            Send sales, purchases, payments and receipts on WhatsApp. Review GST-ready registers, party ledgers and Tally sync here.
          </p>
          <div className="mt-8 max-w-md rounded-xl border border-white/15 bg-white/10 p-4 backdrop-blur">
            <p className="text-[11px] font-bold tracking-[0.3px] text-white/70 uppercase">How it works</p>
            <p className="mt-2 rounded-lg bg-white/90 px-3 py-2 text-sm text-[#191c19]">“Ayush Enterprises se 1 lac aaya + 18% GST kal”</p>
            <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-[#e7f8ee] px-3 py-2 text-sm text-[#0f5132]">
              <span className="flex items-center gap-1.5 font-bold"><CheckCircle2 className="size-4" />Sale summary, saved on “haan”</span>
              <span className="num font-mono text-[13px]">₹1,18,000</span>
            </div>
          </div>
        </div>
        <p className="text-xs text-white/60">Built for Indian small businesses and their accountants · GST and Tally ready</p>
      </section>
      <main className="flex flex-col px-6 py-6 sm:px-10">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2 lg:invisible">
            <span className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground"><Wallet className="size-5" /></span>
            <p className="font-display text-2xl font-bold">Practiq</p>
          </div>
          <Button variant="outline" size="sm" onClick={toggleDark}>
            {dark ? <Sun /> : <Moon />}
            {dark ? "Light" : "Dark"}
          </Button>
        </header>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-sm">
            <h2 className="font-display text-4xl font-bold">Sign in to Practiq</h2>
            <p className="mt-2 text-sm text-muted-foreground">Use the WhatsApp number or email assigned to your firm.</p>
            <form
              className="mt-8 grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void signIn(email, password);
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="email" className="text-xs font-bold">WhatsApp number or email</Label>
                <div className="relative">
                  <User className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input id="email" type="text" autoComplete="username" placeholder="98765 43210 or you@firm.in" value={email} onChange={(event) => setEmail(event.target.value)} className="h-11 bg-card pl-9" />
                </div>
              </div>
              <div className="grid gap-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password" className="text-xs font-bold">Password</Label>
                  <Link href="/forgot" className="text-xs font-bold text-primary hover:underline">Forgot password?</Link>
                </div>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input id="password" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="h-11 bg-card px-9" />
                  <button type="button" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow((value) => !value)} className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground">
                    {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>
              {error ? <p className="rounded-lg bg-error-container px-3 py-2 text-sm text-on-error-container">{error}</p> : null}
              <Button type="submit" size="lg" className="h-11 text-sm" disabled={pending}>
                {pending ? "Signing in…" : "Sign In"}
              </Button>
            </form>
            <div className="mt-8 flex gap-3 rounded-xl border bg-card p-4">
              <MessageCircle className="mt-0.5 size-5 shrink-0 text-whatsapp" />
              <div className="text-sm">
                <p className="font-bold">New to Practiq?</p>
                <p className="mt-1 text-muted-foreground">Accounts are set up by the Practiq team. Send “Hi” to the Practiq WhatsApp bot to request onboarding.</p>
              </div>
            </div>
          </div>
        </div>
        <p className="text-center text-xs text-muted-foreground">Practiq accounting · Encrypted and Tally-compatible</p>
      </main>
    </div>
  );
}
