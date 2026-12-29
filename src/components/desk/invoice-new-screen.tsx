"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The desk's legacy stylesheet zeroes padding on every element and wins over utility classes, so buttons set theirs inline. */
const PAD = { paddingInline: "0.9rem" } as const;

type ClientRow = { id: string; name: string };
type Line = { description: string; hsn: string; quantity: string; rate: string; gstRate: string };
type Saved = { id: string; number: string; total: string; taxable: string; cgst: string; sgst: string; igst: string; roundOff: string; stockNote: string; notInStock: string[] };

const BLANK: Line = { description: "", hsn: "", quantity: "1", rate: "", gstRate: "18" };
const RATES = ["0", "0.25", "3", "5", "12", "18", "28"];
const COLUMNS = "minmax(12rem, 1fr) 6rem 5rem 7rem 5.5rem 2rem";
const today = () => new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
const money = (value: number) => "₹" + value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A sale or purchase invoice entered on the desk and saved straight to the books. */
export function InvoiceNewScreen() {
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [clientId, setClientId] = useState("");
  const [kind, setKind] = useState<"SALES" | "PURCHASE">("SALES");
  const [party, setParty] = useState("");
  const [gstin, setGstin] = useState("");
  const [partyState, setPartyState] = useState("");
  const [date, setDate] = useState(today());
  const [number, setNumber] = useState("");
  const [mode, setMode] = useState<"credit" | "cash" | "bank">("credit");
  const [roundOff, setRoundOff] = useState(true);
  const [lines, setLines] = useState<Line[]>([{ ...BLANK }]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);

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

  const preview = useMemo(() => {
    let taxable = 0;
    let tax = 0;
    for (const line of lines) {
      const value = (Number(line.quantity) || 0) * (Number(line.rate) || 0);
      taxable += value;
      tax += (value * (Number(line.gstRate) || 0)) / 100;
    }
    return { taxable, tax, total: taxable + tax };
  }, [lines]);

  function setLine(index: number, patch: Partial<Line>) {
    setLines((current) => current.map((line, at) => (at === index ? { ...line, ...patch } : line)));
  }

  async function save() {
    const usable = lines.filter((line) => line.description.trim() && Number(line.quantity) > 0);
    if (!clientId) return toast.error("Choose whose books this goes into.");
    if (!party.trim()) return toast.error("Enter the party name.");
    if (usable.length === 0) return toast.error("Add at least one item line.");
    setBusy(true);
    try {
      const payload = await api<{ invoice: Saved }>("/api/invoices", {
        method: "POST",
        body: JSON.stringify({
          clientId,
          kind,
          party,
          gstin,
          partyState,
          date,
          number,
          mode,
          roundOff,
          lines: usable.map((line) => ({ description: line.description, hsn: line.hsn, quantity: Number(line.quantity), rate: Number(line.rate) || 0, gstRate: Number(line.gstRate) || 0 })),
        }),
      });
      setSaved(payload.invoice);
      setLines([{ ...BLANK }]);
      setNumber("");
      toast.success((kind === "SALES" ? "Invoice " : "Purchase ") + payload.invoice.number + " saved.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "The invoice was not saved.");
    } finally {
      setBusy(false);
    }
  }

  const field = "h-9 rounded-md border bg-background px-2 text-sm";
  return (
    <div className="mx-auto grid max-w-4xl gap-4 px-4 py-6 text-sm">
      <div>
        <h1 className="font-display text-3xl">New invoice</h1>
        <p className="text-muted-foreground">Saved to the books at once: ledger, GST and stock are updated together.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="grid gap-1">Books of
          <select className={field} value={clientId} onChange={(event) => setClientId(event.target.value)}>
            {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Type
          <select className={field} value={kind} onChange={(event) => setKind(event.target.value as "SALES" | "PURCHASE")}>
            <option value="SALES">Sale</option>
            <option value="PURCHASE">Purchase</option>
          </select>
        </label>
        <label className="grid gap-1">Date
          <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
        <label className="grid gap-1">{kind === "SALES" ? "Customer" : "Supplier"}
          <Input value={party} onChange={(event) => setParty(event.target.value)} placeholder="Party name" />
        </label>
        <label className="grid gap-1">GSTIN (if registered)
          <Input value={gstin} onChange={(event) => setGstin(event.target.value.toUpperCase())} placeholder="15 characters" maxLength={15} />
        </label>
        <label className="grid gap-1">Party state (if no GSTIN)
          <Input value={partyState} onChange={(event) => setPartyState(event.target.value)} placeholder="e.g. Gujarat" />
        </label>
        <label className="grid gap-1">{kind === "SALES" ? "Invoice no. (blank = next)" : "Supplier's bill no."}
          <Input value={number} onChange={(event) => setNumber(event.target.value)} />
        </label>
        <label className="grid gap-1">Payment
          <select className={field} value={mode} onChange={(event) => setMode(event.target.value as "credit" | "cash" | "bank")}>
            <option value="credit">On credit</option>
            <option value="cash">Cash</option>
            <option value="bank">Bank / UPI</option>
          </select>
        </label>
        <label className="flex items-end gap-2 pb-2">
          <input type="checkbox" checked={roundOff} onChange={(event) => setRoundOff(event.target.checked)} /> Round total to the rupee
        </label>
      </div>

      {/* One row per item. The columns are fixed, so on a narrow screen the table scrolls sideways instead of wrapping. */}
      <div className="overflow-x-auto">
        <div className="grid min-w-[640px] gap-2">
          <div className="grid gap-2 text-xs text-muted-foreground" style={{ gridTemplateColumns: COLUMNS }}>
            <span>Item</span><span>HSN</span><span>Qty</span><span>Rate</span><span>GST %</span><span />
          </div>
          {lines.map((line, index) => (
            <div key={index} className="grid items-center gap-2" style={{ gridTemplateColumns: COLUMNS }}>
              <Input value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} placeholder="Item" aria-label="Item" />
              <Input value={line.hsn} onChange={(event) => setLine(index, { hsn: event.target.value })} placeholder="HSN" aria-label="HSN" />
              <Input value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })} inputMode="decimal" aria-label="Quantity" />
              <Input value={line.rate} onChange={(event) => setLine(index, { rate: event.target.value })} inputMode="decimal" placeholder="0.00" aria-label="Rate" />
              <select className={field} value={line.gstRate} onChange={(event) => setLine(index, { gstRate: event.target.value })} aria-label="GST rate">
                {RATES.map((rate) => <option key={rate} value={rate}>{rate}%</option>)}
              </select>
              <button type="button" className="text-lg text-muted-foreground" aria-label="Remove line" onClick={() => setLines((current) => (current.length > 1 ? current.filter((_, at) => at !== index) : current))}>×</button>
            </div>
          ))}
          <div>
            <Button style={PAD} variant="outline" size="sm" onClick={() => setLines((current) => [...current, { ...BLANK }])}>Add line</Button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border" style={{ padding: "0.75rem" }}>
        <p className="tabular-nums">
          Taxable {money(preview.taxable)} · GST {money(preview.tax)} · <span className="font-medium">Total about {money(preview.total)}</span>
        </p>
        <Button style={PAD} disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save invoice"}</Button>
      </div>

      {saved ? (
        <div className="grid gap-1 rounded-xl border" style={{ padding: "0.75rem" }}>
          <p className="font-medium">Saved {saved.number} · ₹{Number(saved.total).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</p>
          <p className="text-muted-foreground">
            Taxable ₹{saved.taxable}
            {Number(saved.igst) ? " · IGST ₹" + saved.igst : " · CGST ₹" + saved.cgst + " · SGST ₹" + saved.sgst}
            {Number(saved.roundOff) ? " · Round off ₹" + saved.roundOff : ""}
          </p>
          {saved.notInStock.length ? <p className="text-amber-700 dark:text-amber-300">Not stock items, so stock was not moved: {saved.notInStock.join(", ")}</p> : null}
          <a className="underline" href={"/api/books/" + saved.id + "/pdf"} target="_blank" rel="noreferrer">Open the invoice PDF</a>
        </div>
      ) : null}
    </div>
  );
}
