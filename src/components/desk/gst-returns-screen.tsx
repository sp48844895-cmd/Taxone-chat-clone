"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The desk's legacy stylesheet zeroes padding on every element and wins over utility classes, so buttons set theirs inline. */
const PAD = { paddingInline: "0.9rem" } as const;

type ClientRow = { id: string; name: string };
type Rate = { gstRate: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };
type Gstr1 = {
  b2b: { gstin: string; party: string; number: string; date: string; placeOfSupply: string; totalPaise: number; rates: Rate[] }[];
  b2cl: { number: string; date: string; placeOfSupply: string; totalPaise: number; rates: Rate[] }[];
  b2cs: ({ placeOfSupply: string } & Rate)[];
  creditNotes: { party: string; number: string; date: string; totalPaise: number }[];
  hsn: ({ hsn: string; description: string; quantity: number } & Rate)[];
  documents: { from: string; to: string; count: number };
  totals: { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; invoices: number };
  warnings: string[];
};
type Tax = { cgstPaise: number; sgstPaise: number; igstPaise: number };
type Gstr3b = { outward: Tax & { taxablePaise: number }; itc: Tax & { taxablePaise: number }; payable: Tax & { totalPaise: number }; carryForward: Tax; warnings: string[] };

const rupees = (paise: number) => "₹" + (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lastMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};

function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="grid gap-1 rounded-xl bg-amber-500/10 p-3 text-amber-800 dark:text-amber-300">
      {items.map((item) => <li key={item}>{item}</li>)}
    </ul>
  );
}

/** GSTR-1 and GSTR-3B working papers for a month, worked out from the books. */
export function GstReturnsScreen() {
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [clientId, setClientId] = useState("");
  const [period, setPeriod] = useState(lastMonth());
  const [gstr1, setGstr1] = useState<Gstr1 | null>(null);
  const [gstr3b, setGstr3b] = useState<Gstr3b | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<{ clients: ClientRow[] }>("/api/clients")
        .then((payload) => {
          setClients(payload.clients);
          setClientId((current) => current || payload.clients[0]?.id || "");
        })
        .catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function load() {
    if (!clientId) return toast.error("Choose whose books to read.");
    setBusy(true);
    try {
      const query = "clientId=" + clientId + "&period=" + period;
      const [one, three] = await Promise.all([api<Gstr1>("/api/gst?report=gstr1&" + query), api<Gstr3b>("/api/gst?report=gstr3b&" + query)]);
      setGstr1(one);
      setGstr3b(three);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not work out the return.");
    } finally {
      setBusy(false);
    }
  }

  function download() {
    const blob = new Blob([JSON.stringify({ period, gstr1, gstr3b }, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "gst-working-" + period + ".json";
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const field = "h-9 rounded-md border bg-background px-2 text-sm";
  const cell = "px-2 py-1 text-right tabular-nums";
  return (
    <div className="mx-auto grid max-w-4xl gap-4 px-4 py-6 text-sm">
      <div>
        <h1 className="font-display text-3xl">GST returns from the books</h1>
        <p className="text-muted-foreground">
          Working papers for GSTR-1 and GSTR-3B. They are the figures to file from, not a filing: check them, and input credit eligibility, before you file.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1">Books of
          <select className={field} value={clientId} onChange={(event) => setClientId(event.target.value)}>
            {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Month
          <Input type="month" value={period} onChange={(event) => setPeriod(event.target.value)} />
        </label>
        <Button style={PAD} disabled={busy} onClick={() => void load()}>{busy ? "Working…" : "Work out"}</Button>
        {gstr1 ? <Button style={PAD} variant="outline" onClick={download}>Download</Button> : null}
      </div>

      {gstr3b ? (
        <section className="grid gap-2 rounded-xl border p-4">
          <h2 className="font-medium">GSTR-3B summary</h2>
          <table className="w-full">
            <thead className="text-xs text-muted-foreground">
              <tr><th className="px-2 py-1 text-left font-normal" /><th className={cell + " font-normal"}>Taxable</th><th className={cell + " font-normal"}>CGST</th><th className={cell + " font-normal"}>SGST</th><th className={cell + " font-normal"}>IGST</th></tr>
            </thead>
            <tbody>
              <tr><td className="px-2 py-1">3.1(a) Outward supplies</td><td className={cell}>{rupees(gstr3b.outward.taxablePaise)}</td><td className={cell}>{rupees(gstr3b.outward.cgstPaise)}</td><td className={cell}>{rupees(gstr3b.outward.sgstPaise)}</td><td className={cell}>{rupees(gstr3b.outward.igstPaise)}</td></tr>
              <tr><td className="px-2 py-1">4(A)(5) Input credit recorded</td><td className={cell}>{rupees(gstr3b.itc.taxablePaise)}</td><td className={cell}>{rupees(gstr3b.itc.cgstPaise)}</td><td className={cell}>{rupees(gstr3b.itc.sgstPaise)}</td><td className={cell}>{rupees(gstr3b.itc.igstPaise)}</td></tr>
              <tr className="font-medium"><td className="px-2 py-1">Payable in cash</td><td className={cell}>{rupees(gstr3b.payable.totalPaise)}</td><td className={cell}>{rupees(gstr3b.payable.cgstPaise)}</td><td className={cell}>{rupees(gstr3b.payable.sgstPaise)}</td><td className={cell}>{rupees(gstr3b.payable.igstPaise)}</td></tr>
              <tr><td className="px-2 py-1">Credit carried forward</td><td className={cell} /><td className={cell}>{rupees(gstr3b.carryForward.cgstPaise)}</td><td className={cell}>{rupees(gstr3b.carryForward.sgstPaise)}</td><td className={cell}>{rupees(gstr3b.carryForward.igstPaise)}</td></tr>
            </tbody>
          </table>
          <Warnings items={gstr3b.warnings} />
        </section>
      ) : null}

      {gstr1 ? (
        <section className="grid gap-3 rounded-xl border p-4">
          <h2 className="font-medium">GSTR-1</h2>
          <p className="text-muted-foreground">
            {gstr1.totals.invoices} invoices{gstr1.documents.count ? " (" + gstr1.documents.from + " to " + gstr1.documents.to + ")" : ""} · taxable {rupees(gstr1.totals.taxablePaise)} · tax{" "}
            {rupees(gstr1.totals.cgstPaise + gstr1.totals.sgstPaise + gstr1.totals.igstPaise)}
          </p>
          <Warnings items={gstr1.warnings} />
          <p>B2B invoices: {gstr1.b2b.length} · B2C large: {gstr1.b2cl.length} · B2C small rows: {gstr1.b2cs.length} · Credit notes: {gstr1.creditNotes.length}</p>
          {gstr1.b2b.length ? (
            <table className="w-full">
              <thead className="text-xs text-muted-foreground"><tr><th className="px-2 py-1 text-left font-normal">B2B invoice</th><th className="px-2 py-1 text-left font-normal">GSTIN</th><th className={cell + " font-normal"}>Value</th></tr></thead>
              <tbody>{gstr1.b2b.map((row) => <tr key={row.number + row.gstin}><td className="px-2 py-1">{row.number} · {row.date} · {row.party}</td><td className="px-2 py-1">{row.gstin}</td><td className={cell}>{rupees(row.totalPaise)}</td></tr>)}</tbody>
            </table>
          ) : null}
          {gstr1.hsn.length ? (
            <table className="w-full">
              <thead className="text-xs text-muted-foreground"><tr><th className="px-2 py-1 text-left font-normal">HSN</th><th className={cell + " font-normal"}>Rate</th><th className={cell + " font-normal"}>Qty</th><th className={cell + " font-normal"}>Taxable</th><th className={cell + " font-normal"}>Tax</th></tr></thead>
              <tbody>{gstr1.hsn.map((row) => <tr key={row.hsn + row.gstRate}><td className="px-2 py-1">{row.hsn} · {row.description}</td><td className={cell}>{row.gstRate}%</td><td className={cell}>{row.quantity}</td><td className={cell}>{rupees(row.taxablePaise)}</td><td className={cell}>{rupees(row.cgstPaise + row.sgstPaise + row.igstPaise)}</td></tr>)}</tbody>
            </table>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
