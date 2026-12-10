"use client";

import { useEffect, useState } from "react";

import { api } from "@/components/desk/api";

type Mail = { id: string; to: string; subject: string; body: string; createdAt: string };

export default function OutboxPage() {
  const [mail, setMail] = useState<Mail[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<{ mail: Mail[] }>("/api/outbox").then((payload) => setMail(payload.mail)).catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load the outbox.");
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  return (
    <div className="mx-auto grid max-w-3xl gap-3 px-4 py-6">
      <h1 className="font-display text-3xl">Outbox</h1>
      <p className="text-sm text-muted-foreground">Mock mode keeps the set-password link here. Resend or SMTP sends the same message when those variables are set.</p>
      {mail.map((item) => (
        <article key={item.id} className="rounded-xl border p-3 text-sm">
          <p className="font-medium">{item.subject}</p>
          <p className="text-xs text-muted-foreground">{item.to} · {new Date(item.createdAt).toLocaleString()}</p>
          <pre className="mt-2 whitespace-pre-wrap">{item.body}</pre>
        </article>
      ))}
      {mail.length === 0 ? <p className="text-sm text-muted-foreground">No mail yet.</p> : null}
    </div>
  );
}
