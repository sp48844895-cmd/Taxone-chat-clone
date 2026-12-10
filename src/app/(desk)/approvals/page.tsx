"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { api } from "@/components/desk/api";

type Payload = {
  approvals: { id: string; phone: string; status: string; expiresAt: string | null }[];
  held: { id: string; phone: string; body: string; createdAt: string }[];
};

export default function ApprovalsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    api<Payload>("/api/approvals").then(setData).catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load approvals."));
  }

  useEffect(() => {
    const timer = window.setTimeout(load, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function setStatus(phone: string, status: "APPROVED" | "BLOCKED") {
    try {
      setData(await api<Payload>("/api/approvals", { method: "POST", body: JSON.stringify({ phone, status, expiresAt: null }) }));
      toast.success(status === "APPROVED" ? "Number approved." : "Number blocked.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not update the number.");
    }
  }

  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  return (
    <div className="mx-auto grid max-w-3xl gap-4 px-4 py-6">
      <h1 className="font-display text-3xl">Approvals</h1>
      <p className="text-sm text-muted-foreground">Unapproved numbers are stored here and get no WhatsApp reply.</p>
      <ul className="divide-y rounded-xl border">
        {(data?.held ?? []).map((item) => (
          <li key={item.id} className="grid gap-2 px-3 py-3 text-sm">
            <p className="font-medium">{item.phone}</p>
            <p className="whitespace-pre-wrap text-muted-foreground">{item.body || "(no text)"}</p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void setStatus(item.phone, "APPROVED")}>Approve</Button>
              <Button size="sm" variant="outline" onClick={() => void setStatus(item.phone, "BLOCKED")}>Block</Button>
            </div>
          </li>
        ))}
        {data && data.held.length === 0 ? <li className="px-3 py-4 text-sm text-muted-foreground">No messages waiting.</li> : null}
      </ul>
      <h2 className="font-medium">Numbers</h2>
      <ul className="text-sm">{data?.approvals.map((item) => <li key={item.id}>{item.phone} · {item.status}{item.expiresAt ? ` · until ${item.expiresAt.slice(0, 10)}` : ""}</li>)}</ul>
    </div>
  );
}
