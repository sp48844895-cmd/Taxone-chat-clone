"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { api } from "./api";

export function RegisterScreen() {
  const router = useRouter();
  const [firmName, setFirmName] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ firmName, name, email, password }),
      });
      router.replace("/app?m=inbox");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the firm.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center px-6 py-12">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-sm">
        <p className="font-display text-4xl">Practiq</p>
        <h1 className="mt-6 font-display text-3xl">Open a workspace</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          You become the admin. Invite staff later from Settings. WhatsApp stays in mock mode until you add Cloud API credentials.
        </p>
        <div className="mt-6 grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="firm">Firm name</Label>
            <Input id="firm" value={firmName} onChange={(event) => setFirmName(event.target.value)} className="h-10" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="name">Your name</Label>
            <Input id="name" value={name} onChange={(event) => setName(event.target.value)} className="h-10" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} className="h-10" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="h-10"
              required
            />
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" className="h-10" disabled={pending}>
            {pending ? "Creating…" : "Create workspace"}
          </Button>
        </div>
        <p className="mt-6 text-sm text-muted-foreground">
          Already on a desk? <Link href="/login" className="text-primary underline-offset-4 hover:underline">Sign in</Link>
        </p>
      </form>
    </main>
  );
}
