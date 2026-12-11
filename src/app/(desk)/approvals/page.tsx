"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { PasswordReveal, welcomeNote, type Revealed } from "@/components/desk/password-reveal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Row = {
  phone: string;
  phoneDisplay: string;
  profileName: string;
  status: "PENDING" | "BLOCKED";
  firstAt: string;
  lastAt: string;
  messages: { id: string; body: string; createdAt: string }[];
};
type Payload = { pending: Row[]; blocked: Row[] };
type Created = { name: string; login: string; password: string; replayed: number; welcome: string };

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export default function ApprovalsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Payload>("/api/approvals")
        .then(setData)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load approvals."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function act(row: Row, action: "approve" | "block" | "unblock") {
    if (action === "block" && !window.confirm(`Reject ${row.phoneDisplay}? Their messages are deleted and the number stays blocked.`)) {
      return;
    }
    setBusy(row.phone);
    try {
      const body =
        action === "approve"
          ? { action, phone: row.phone, name: names[row.phone] ?? row.profileName, email: emails[row.phone] ?? "" }
          : { action, phone: row.phone };
      const next = await api<Payload & { created?: Created }>("/api/approvals", { method: "POST", body: JSON.stringify(body) });
      setData({ pending: next.pending, blocked: next.blocked });
      if (next.created) {
        setRevealed({
          title: `Customer account created for ${next.created.name}`,
          login: next.created.login,
          password: next.created.password,
          note: welcomeNote(next.created.welcome, next.created.replayed),
        });
        toast.success("Approved. The customer account is ready.");
      } else {
        toast.success(action === "block" ? "Number rejected." : "Number moved back to pending.");
      }
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not update the number.");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  return (
    <div className="mx-auto grid max-w-3xl gap-4 overflow-y-auto px-4 py-6">
      <div>
        <h1 className="font-display text-3xl">Approvals</h1>
        <p className="text-sm text-muted-foreground">
          New WhatsApp numbers wait here and get no reply. Approve creates the customer&apos;s own account and login, and moves
          their messages into it. Reject keeps the number blocked.
        </p>
      </div>
      {revealed ? <PasswordReveal value={revealed} onClose={() => setRevealed(null)} /> : null}
      <ul className="divide-y rounded-xl border">
        {(data?.pending ?? []).map((row) => (
          <li key={row.phone} className="grid gap-3 px-4 py-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-medium">
                {row.phoneDisplay}
                {row.profileName ? <span className="text-muted-foreground"> · WhatsApp name: {row.profileName}</span> : null}
              </p>
              <p className="text-xs text-muted-foreground">Last message {when(row.lastAt)}</p>
            </div>
            <ul className="grid gap-1 rounded-lg bg-muted/40 p-2">
              {row.messages.slice(-5).map((message) => (
                <li key={message.id} className="whitespace-pre-wrap">
                  <span className="text-xs text-muted-foreground">{when(message.createdAt)} · </span>
                  {message.body || "(no text)"}
                </li>
              ))}
              {row.messages.length === 0 ? <li className="text-muted-foreground">No messages kept.</li> : null}
              {row.messages.length > 5 ? <li className="text-xs text-muted-foreground">{row.messages.length - 5} older messages</li> : null}
            </ul>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1 text-xs text-muted-foreground">
                Firm / customer name
                <Input
                  value={names[row.phone] ?? row.profileName}
                  placeholder={row.phoneDisplay}
                  onChange={(event) => setNames((current) => ({ ...current, [row.phone]: event.target.value }))}
                />
              </label>
              <label className="grid gap-1 text-xs text-muted-foreground">
                Login email (optional, they can also use the number)
                <Input
                  type="email"
                  value={emails[row.phone] ?? ""}
                  placeholder="name@example.com"
                  onChange={(event) => setEmails((current) => ({ ...current, [row.phone]: event.target.value }))}
                />
              </label>
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy === row.phone} onClick={() => void act(row, "approve")}>
                {busy === row.phone ? "Working…" : "Approve & create login"}
              </Button>
              <Button size="sm" variant="outline" disabled={busy === row.phone} onClick={() => void act(row, "block")}>
                Reject
              </Button>
            </div>
          </li>
        ))}
        {data && data.pending.length === 0 ? <li className="px-4 py-4 text-sm text-muted-foreground">No numbers waiting.</li> : null}
        {!data ? <li className="px-4 py-4 text-sm text-muted-foreground">Loading…</li> : null}
      </ul>
      {data && data.blocked.length > 0 ? (
        <>
          <h2 className="font-medium">Rejected numbers</h2>
          <ul className="divide-y rounded-xl border text-sm">
            {data.blocked.map((row) => (
              <li key={row.phone} className="flex items-center justify-between gap-2 px-4 py-2">
                <span>
                  {row.phoneDisplay}
                  {row.profileName ? <span className="text-muted-foreground"> · {row.profileName}</span> : null}
                </span>
                <Button size="sm" variant="ghost" disabled={busy === row.phone} onClick={() => void act(row, "unblock")}>
                  Unblock
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
