"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/components/desk/api";

type Home = {
  gst: string;
  vouchers: { id: string; voucherNumber: string; voucherDate: string; kind: string; amount: string; status: string }[];
  parties: { id: string; name: string }[];
  files: { id: string; filename: string | null }[];
};

export default function PortalPage() {
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Home>("/api/portal").then(setHome).catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not open the portal."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  if (!home) return <p className="p-6 text-sm text-muted-foreground">Loading your books…</p>;
  return (
    <div className="mx-auto grid max-w-3xl gap-4 px-4 py-6">
      <h1 className="font-display text-3xl">Your books</h1>
      <p className="text-sm">GST in these vouchers: ₹{home.gst}</p>
      <ul className="text-sm">{home.vouchers.map((voucher) => <li key={voucher.id}>{voucher.voucherDate} {voucher.voucherNumber} {voucher.kind} ₹{voucher.amount} {voucher.status}</li>)}</ul>
      <h2 className="font-medium">Parties</h2>
      <ul className="text-sm">{home.parties.map((party) => <li key={party.id}>{party.name}</li>)}</ul>
      <h2 className="font-medium">Files</h2>
      <ul className="text-sm">{home.files.map((file) => <li key={file.id}><a className="underline" href={`/api/messages/${file.id}/file`}>{file.filename}</a></li>)}</ul>
      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void api("/api/portal/password", { method: "POST", body: JSON.stringify({ action: "change", password }) }); }}>
        <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="New password" />
        <Button type="submit">Change password</Button>
      </form>
    </div>
  );
}
