"use client";

import { AlertTriangle, ArrowDownUp, Boxes, Download, IndianRupee, PackageMinus, PackagePlus, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "cn";

import { booksHref } from "@/lib/app-route";

import { api } from "./api";
import { Field, Modal, Select } from "./money-screen";
import { qtyWithPack } from "@/lib/stock/units";

import { Page, Panel, StatCard, inr, shortDate } from "./ui-kit";

type Item = {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  unit: string;
  packUnit: string;
  packSize: number;
  ratePer: string;
  hsn: string;
  gstRate: number;
  sku: string;
  category: string;
  aliases: string[];
  purchasePrice: number;
  salePrice: number;
  openingStock: number;
  lowStock: number;
  current: number;
  value: number;
  low: boolean;
};
type Summary = { itemId: string; name: string; unit: string; opening: number; purchased: number; sold: number; manualIn: number; manualOut: number; adjusted: number; closing: number; soldValue: number };
type Payload = {
  clients: { id: string; name: string }[];
  clientId: string;
  canEdit: boolean;
  units: string[];
  categories: string[];
  range: { from: string; to: string };
  totals: { value: number; saleValue: number; units: number; count: number; low: number; out: number };
  items: Item[];
  summary: Summary[];
  movers: { fast: Summary[]; slow: Summary[] };
};
type Ledger = {
  item: Item;
  opening: number;
  canEdit: boolean;
  ledger: { id: string; date: string; type: string; label: string; qty: number; rate: number; balance: number; reason: string; source: string; voucher: { id: string; number: string; party: string } | null }[];
};
type Form = { id?: string; clientId: string; name: string; unit: string; packUnit: string; packSize: string; ratePer: string; aliases: string; hsn: string; gstRate: string; purchasePrice: string; salePrice: string; openingStock: string; lowStock: string; sku: string; category: string };
type Move = { type: "IN" | "OUT" | "ADJUST"; qty: string; unit: string; rate: string; date: string; reason: string };

function indiaToday(): string {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

const num = (value: string) => {
  const parsed = Number(value.replace(/[,₹\s]/g, ""));
  return Number.isFinite(parsed) ? parsed : NaN;
};
const qty = (value: number, unit = "") => value.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + (unit ? " " + unit : "");
const input = "h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground";

export function StockScreen() {
  const [clientId, setClientId] = useState("");
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [q, setQ] = useState("");
  const [range, setRange] = useState(() => ({ from: indiaToday().slice(0, 8) + "01", to: indiaToday() }));
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<"items" | "report">("items");

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (clientId) params.set("clientId", clientId);
    if (status) params.set("status", status);
    if (category) params.set("category", category);
    if (q.trim()) params.set("q", q.trim());
    params.set("from", range.from);
    params.set("to", range.to);
    return params.toString();
  }, [clientId, status, category, q, range]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Payload>("/api/stock?" + query)
        .then((next) => {
          setData(next);
          setError(null);
        })
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load stock."));
    }, q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, q, reload]);

  const activeClient = clientId || data?.clientId || "";

  function openNew() {
    const fallback = data?.clients.length === 1 ? data.clients[0]!.id : "";
    setForm({ clientId: activeClient || fallback, name: "", unit: "pcs", packUnit: "", packSize: "", ratePer: "unit", aliases: "", hsn: "", gstRate: "", purchasePrice: "", salePrice: "", openingStock: "", lowStock: "", sku: "", category: "" });
  }

  function openEdit(item: Item) {
    setForm({
      id: item.id,
      clientId: item.clientId,
      name: item.name,
      unit: item.unit,
      packUnit: item.packUnit,
      packSize: item.packSize ? String(item.packSize) : "",
      ratePer: item.ratePer,
      aliases: item.aliases.join(", "),
      hsn: item.hsn,
      gstRate: item.gstRate ? String(item.gstRate) : "",
      purchasePrice: item.purchasePrice ? String(item.purchasePrice) : "",
      salePrice: item.salePrice ? String(item.salePrice) : "",
      openingStock: item.openingStock ? String(item.openingStock) : "",
      lowStock: item.lowStock ? String(item.lowStock) : "",
      sku: item.sku,
      category: item.category,
    });
  }

  async function save() {
    if (!form) return;
    if (!form.clientId) return toast.error("Choose a client first.");
    if (form.name.trim().length < 2) return toast.error("Enter the item name.");
    const numbers = { gstRate: form.gstRate, purchasePrice: form.purchasePrice, salePrice: form.salePrice, openingStock: form.openingStock, lowStock: form.lowStock };
    const parsed: Record<string, number> = {};
    for (const [key, value] of Object.entries(numbers)) {
      if (!value.trim()) continue;
      const n = num(value);
      if (Number.isNaN(n)) return toast.error("Check the number in " + key + ".");
      parsed[key] = n;
    }
    const packSize = form.packSize.trim() ? num(form.packSize) : 0;
    if (Number.isNaN(packSize) || packSize < 0) return toast.error("Check the pack size.");
    if (form.packUnit && !packSize) return toast.error("Enter how much " + form.unit + " one " + form.packUnit + " holds.");
    setSaving(true);
    try {
      const body = { name: form.name, unit: form.unit, packUnit: form.packUnit, packSize: form.packUnit ? packSize : 0, ratePer: form.packUnit ? form.ratePer : "unit", aliases: form.aliases.split(",").map((alias) => alias.trim()).filter(Boolean), hsn: form.hsn, sku: form.sku, category: form.category, ...parsed };
      if (form.id) await api("/api/stock/" + form.id, { method: "PUT", body: JSON.stringify(body) });
      else await api("/api/stock", { method: "POST", body: JSON.stringify({ ...body, clientId: form.clientId }) });
      toast.success(form.id ? "Item updated." : "Item added.");
      setForm(null);
      setReload((value) => value + 1);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(item: Item) {
    if (!window.confirm("Delete " + item.name + "? Its stock history goes too. Invoices stay.")) return;
    try {
      await api("/api/stock/" + item.id, { method: "DELETE" });
      toast.success("Item deleted.");
      setReload((value) => value + 1);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not delete.");
    }
  }

  if (error && !data) return <Page><p className="text-sm text-destructive">{error}</p></Page>;
  const t = data?.totals;
  const multiClient = (data?.clients.length ?? 0) > 1;
  const exportBase = "/api/stock?" + query;
  const active = (data?.summary ?? []).filter((row) => row.purchased || row.sold || row.manualIn || row.manualOut || row.adjusted);

  return (
    <Page wide>
      <section className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        {multiClient ? <Field label="Client"><Select value={clientId} onChange={setClientId} options={[["", "All clients"], ...(data?.clients ?? []).map((client) => [client.id, client.name] as [string, string])]} /></Field> : null}
        <Field label="Stock"><Select value={status} onChange={setStatus} options={[["", "All items"], ["in", "In stock"], ["low", "Low / out"], ["out", "Out of stock"]]} /></Field>
        <Field label="Category"><Select value={category} onChange={setCategory} options={[["", "All categories"], ...(data?.categories ?? []).map((name) => [name, name] as [string, string])]} /></Field>
        <Field label="Search"><input className={cn(input, "w-44")} placeholder="Name, SKU, HSN" value={q} onChange={(event) => setQ(event.target.value)} /></Field>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" render={<a href={exportBase + "&format=csv"} />}><Download />CSV</Button>
          <Button variant="outline" render={<a href={exportBase + "&format=xlsx"} />}><Download />Excel</Button>
          {data?.canEdit ? <Button onClick={openNew}><Plus />Item</Button> : null}
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Stock value" value={inr(t?.value ?? 0)} hint="At purchase rate" icon={IndianRupee} tone="primary" />
        <StatCard label="Sale value" value={inr(t?.saleValue ?? 0)} hint="At sale rate" icon={ArrowDownUp} tone="info" />
        <StatCard label="Items" value={String(t?.count ?? 0)} hint={qty(t?.units ?? 0) + " units in stock"} icon={Boxes} tone="whatsapp" />
        <StatCard label="Low / out" value={String(t?.low ?? 0) + " / " + String(t?.out ?? 0)} hint="Low stock / out of stock" icon={AlertTriangle} tone="warning" />
      </section>

      <div className="flex gap-1 rounded-lg border p-0.5 self-start">
        {([["items", "Items"], ["report", "Movement report"]] as const).map(([value, label]) => (
          <button key={value} type="button" onClick={() => setTab(value)} className={cn("h-8 rounded-md px-3 text-sm font-bold", tab === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>{label}</button>
        ))}
      </div>

      {tab === "items" ? (
        <section className="overflow-hidden rounded-xl border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
                <tr>
                  <th className="px-5 py-3">Item</th>
                  <th className="px-3 py-3 text-right">In stock</th>
                  <th className="px-3 py-3 text-right">Purchase rate</th>
                  <th className="px-3 py-3 text-right">Sale rate</th>
                  <th className="px-3 py-3 text-right">Value</th>
                  <th className="px-3 py-3">HSN / GST</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data?.items.map((item) => (
                  <tr key={item.id} className="cursor-pointer hover:bg-surface-low" onClick={() => setOpen(item.id)}>
                    <td className="max-w-[300px] px-5 py-3">
                      <span className="block truncate font-bold">{item.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{[item.category, item.sku, multiClient ? item.clientName : ""].filter(Boolean).join(" · ") || item.unit}</span>
                    </td>
                    <td className="num px-3 py-3 text-right font-mono text-[13px] font-bold">
                      <span className={cn(item.current <= 0 ? "text-rose-700 dark:text-rose-300" : item.low ? "text-amber-700 dark:text-amber-300" : "")}>{qtyWithPack(item.current, item)}</span>
                      {item.current <= 0 ? <span className="ml-2 rounded-full bg-rose-500/15 px-2 py-0.5 text-xs text-rose-700 dark:text-rose-300">Out</span> : item.low ? <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">Low</span> : null}
                    </td>
                    <td className="num px-3 py-3 text-right font-mono text-[13px]">{item.purchasePrice ? inr(item.purchasePrice, 2) + (item.packUnit && item.packSize ? "/" + (item.ratePer === "pack" ? item.packUnit : item.unit) : "") : "—"}</td>
                    <td className="num px-3 py-3 text-right font-mono text-[13px]">{item.salePrice ? inr(item.salePrice, 2) + (item.packUnit && item.packSize ? "/" + (item.ratePer === "pack" ? item.packUnit : item.unit) : "") : "—"}</td>
                    <td className="num px-3 py-3 text-right font-mono text-[13px] font-bold">{inr(item.value, 2)}</td>
                    <td className="px-3 py-3 text-xs text-muted-foreground">{item.hsn || "—"}{item.gstRate ? " · " + item.gstRate + "%" : ""}</td>
                    <td className="px-5 py-3" onClick={(event) => event.stopPropagation()}>
                      <div className="flex justify-end gap-1">
                        {data.canEdit ? <Button variant="ghost" size="icon-sm" aria-label="Edit" onClick={() => openEdit(item)}><Pencil /></Button> : null}
                        {data.canEdit ? <Button variant="ghost" size="icon-sm" aria-label="Delete" onClick={() => void remove(item)}><Trash2 /></Button> : null}
                      </div>
                    </td>
                  </tr>
                ))}
                {data && data.items.length === 0 ? (
                  <tr><td colSpan={7} className="px-5 py-10 text-center text-sm text-muted-foreground">No items yet. Add one here, or send <b>item add Maggi 12 rs 100 pcs</b> on WhatsApp.</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <>
          <section className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
            <Field label="From"><input type="date" className={input} value={range.from} onChange={(event) => event.target.value && setRange({ ...range, from: event.target.value })} /></Field>
            <Field label="To"><input type="date" className={input} value={range.to} onChange={(event) => event.target.value && setRange({ ...range, to: event.target.value })} /></Field>
          </section>
          <section className="grid gap-4 lg:grid-cols-2">
            <Panel title="Fast moving" subtitle="Most sold in this period">
              <ul className="grid gap-2 px-5 py-4 text-sm">
                {(data?.movers.fast ?? []).map((row) => <li key={row.itemId} className="flex justify-between gap-2"><span className="truncate font-bold">{row.name}</span><span className="num font-mono text-[13px]">{qty(row.sold, row.unit)} sold</span></li>)}
                {(data?.movers.fast.length ?? 0) === 0 ? <li className="text-muted-foreground">No sales in this period.</li> : null}
              </ul>
            </Panel>
            <Panel title="Slow moving" subtitle="In stock, sold little or nothing">
              <ul className="grid gap-2 px-5 py-4 text-sm">
                {(data?.movers.slow ?? []).map((row) => <li key={row.itemId} className="flex justify-between gap-2"><span className="truncate font-bold">{row.name}</span><span className="num font-mono text-[13px]">{qty(row.sold)} sold · {qty(row.closing, row.unit)} left</span></li>)}
                {(data?.movers.slow.length ?? 0) === 0 ? <li className="text-muted-foreground">Nothing slow right now.</li> : null}
              </ul>
            </Panel>
          </section>
          <section className="overflow-hidden rounded-xl border bg-card">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
                  <tr>
                    <th className="px-5 py-3">Item</th>
                    <th className="px-3 py-3 text-right">Opening</th>
                    <th className="px-3 py-3 text-right">Purchased</th>
                    <th className="px-3 py-3 text-right">Sold</th>
                    <th className="px-3 py-3 text-right">In / Out</th>
                    <th className="px-3 py-3 text-right">Adjusted</th>
                    <th className="px-3 py-3 text-right">Closing</th>
                    <th className="px-5 py-3 text-right">Sales</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {active.map((row) => (
                    <tr key={row.itemId} className="hover:bg-surface-low">
                      <td className="px-5 py-3 font-bold">{row.name}</td>
                      <td className="num px-3 py-3 text-right font-mono text-[13px]">{qty(row.opening)}</td>
                      <td className="num px-3 py-3 text-right font-mono text-[13px]">{row.purchased ? "+" + qty(row.purchased) : "—"}</td>
                      <td className="num px-3 py-3 text-right font-mono text-[13px]">{row.sold ? "−" + qty(row.sold) : "—"}</td>
                      <td className="num px-3 py-3 text-right font-mono text-[13px]">{row.manualIn || row.manualOut ? "+" + qty(row.manualIn) + " / −" + qty(row.manualOut) : "—"}</td>
                      <td className="num px-3 py-3 text-right font-mono text-[13px]">{row.adjusted ? (row.adjusted > 0 ? "+" : "") + qty(row.adjusted) : "—"}</td>
                      <td className="num px-3 py-3 text-right font-mono text-[13px] font-bold">{qty(row.closing, row.unit)}</td>
                      <td className="num px-5 py-3 text-right font-mono text-[13px]">{row.soldValue ? inr(row.soldValue, 2) : "—"}</td>
                    </tr>
                  ))}
                  {active.length === 0 ? <tr><td colSpan={8} className="px-5 py-10 text-center text-sm text-muted-foreground">No stock movement between {shortDate(range.from)} and {shortDate(range.to)}.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {form ? (
        <Modal title={form.id ? "Edit item" : "New item"} onClose={() => setForm(null)}>
          <div className="grid gap-3 sm:grid-cols-2">
            {!form.id && multiClient ? <div className="sm:col-span-2"><Field label="Client"><Select value={form.clientId} onChange={(value) => setForm({ ...form, clientId: value })} options={[["", "Choose client"], ...(data?.clients ?? []).map((client) => [client.id, client.name] as [string, string])]} /></Field></div> : null}
            <div className="sm:col-span-2"><Field label="Name"><input className={input} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Maggi 70g" autoFocus /></Field></div>
            <Field label="Unit"><Select value={form.unit} onChange={(value) => setForm({ ...form, unit: value })} options={[...new Set([...(data?.units ?? ["pcs"]), form.unit])].map((unit) => [unit, unit] as [string, string])} /></Field>
            <Field label="Pack (optional)"><Select value={form.packUnit} onChange={(value) => setForm({ ...form, packUnit: value, packSize: value ? form.packSize : "", ratePer: value ? "pack" : "unit" })} options={[["", "No pack"], ...["bag", "box", "carton", "pkt", "bottle", "roll", "set"].filter((unit) => unit !== form.unit).map((unit) => [unit, unit] as [string, string])]} /></Field>
            {form.packUnit ? (
              <>
                <Field label={"1 " + form.packUnit + " holds (" + form.unit + ")"}><input className={input} inputMode="decimal" value={form.packSize} onChange={(event) => setForm({ ...form, packSize: event.target.value })} placeholder="30" /></Field>
                <Field label="Rates are per"><Select value={form.ratePer} onChange={(value) => setForm({ ...form, ratePer: value })} options={[["pack", form.packUnit], ["unit", form.unit]]} /></Field>
              </>
            ) : null}
            <Field label={"Opening stock" + (form.packUnit ? " (in " + form.unit + ")" : "")}><input className={input} inputMode="decimal" value={form.openingStock} onChange={(event) => setForm({ ...form, openingStock: event.target.value })} placeholder="0" /></Field>
            <Field label={"Purchase rate (₹)" + (form.packUnit ? " per " + (form.ratePer === "pack" ? form.packUnit : form.unit) : "")}><input className={input} inputMode="decimal" value={form.purchasePrice} onChange={(event) => setForm({ ...form, purchasePrice: event.target.value })} /></Field>
            <Field label={"Sale rate (₹)" + (form.packUnit ? " per " + (form.ratePer === "pack" ? form.packUnit : form.unit) : "")}><input className={input} inputMode="decimal" value={form.salePrice} onChange={(event) => setForm({ ...form, salePrice: event.target.value })} /></Field>
            <Field label="Low stock level"><input className={input} inputMode="decimal" value={form.lowStock} onChange={(event) => setForm({ ...form, lowStock: event.target.value })} placeholder="Alert at or below" /></Field>
            <Field label="GST %"><input className={input} inputMode="decimal" value={form.gstRate} onChange={(event) => setForm({ ...form, gstRate: event.target.value })} /></Field>
            <Field label="HSN"><input className={input} value={form.hsn} onChange={(event) => setForm({ ...form, hsn: event.target.value })} /></Field>
            <Field label="SKU"><input className={input} value={form.sku} onChange={(event) => setForm({ ...form, sku: event.target.value })} /></Field>
            <Field label="Category"><input className={input} value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} list="stock-categories" /></Field>
            <Field label="Other names (comma separated)"><input className={input} value={form.aliases} onChange={(event) => setForm({ ...form, aliases: event.target.value })} placeholder="maggie, noodles" /></Field>
            <datalist id="stock-categories">{(data?.categories ?? []).map((name) => <option key={name} value={name} />)}</datalist>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </Modal>
      ) : null}

      {open ? <ItemDrawer id={open} onClose={() => setOpen(null)} onChanged={() => setReload((value) => value + 1)} /> : null}
    </Page>
  );
}

function ItemDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<Ledger | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Ledger>("/api/stock/" + id)
      .then(setData)
      .catch((caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not load the item."));
  }, [id, reload]);

  async function saveMove() {
    if (!move) return;
    const amount = num(move.qty);
    if (Number.isNaN(amount) || amount < 0 || (move.type !== "ADJUST" && amount === 0)) return toast.error("Enter a quantity.");
    const rate = move.rate.trim() ? num(move.rate) : undefined;
    if (rate !== undefined && Number.isNaN(rate)) return toast.error("Check the rate.");
    setBusy(true);
    try {
      await api("/api/stock/" + id + "/move", { method: "POST", body: JSON.stringify({ type: move.type, qty: amount, unit: move.unit, rate, date: move.date, reason: move.reason }) });
      toast.success("Stock updated.");
      setMove(null);
      setReload((value) => value + 1);
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  async function removeMove(moveId: string) {
    if (!window.confirm("Delete this stock entry?")) return;
    try {
      await api("/api/stock/" + id + "/move?moveId=" + encodeURIComponent(moveId), { method: "DELETE" });
      toast.success("Entry deleted.");
      setReload((value) => value + 1);
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not delete.");
    }
  }

  const item = data?.item;
  return (
    <Modal title={item ? item.name : "Item"} onClose={onClose}>
      {item ? (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-lg border p-3"><p className="text-xs font-bold text-muted-foreground">In stock</p><p className={cn("text-lg font-bold", item.current <= 0 ? "text-rose-700 dark:text-rose-300" : item.low ? "text-amber-700 dark:text-amber-300" : "")}>{qtyWithPack(item.current, item)}</p></div>
            <div className="rounded-lg border p-3"><p className="text-xs font-bold text-muted-foreground">Value</p><p className="text-lg font-bold">{inr(item.value, 2)}</p></div>
          </div>
          <p className="text-xs text-muted-foreground">
            Opening {qtyWithPack(data.opening, item)}
            {item.lowStock ? " · Low at " + qtyWithPack(item.lowStock, item) : ""}
            {item.salePrice ? " · Sale " + inr(item.salePrice, 2) : ""}
            {item.purchasePrice ? " · Purchase " + inr(item.purchasePrice, 2) : ""}
            {item.aliases.length ? " · Also: " + item.aliases.join(", ") : ""}
          </p>
          {data.canEdit && !move ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setMove({ type: "IN", qty: "", unit: item.unit, rate: "", date: indiaToday(), reason: "" })}><PackagePlus />Stock in</Button>
              <Button variant="outline" onClick={() => setMove({ type: "OUT", qty: "", unit: item.unit, rate: "", date: indiaToday(), reason: "" })}><PackageMinus />Stock out</Button>
              <Button variant="outline" onClick={() => setMove({ type: "ADJUST", qty: String(item.current), unit: item.unit, rate: "", date: indiaToday(), reason: "Physical count" })}><ArrowDownUp />Adjust</Button>
            </div>
          ) : null}
          {move ? (
            <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
              <Field label={move.type === "ADJUST" ? "Actual stock now" : move.type === "IN" ? "Quantity in" : "Quantity out"}><input className={input} inputMode="decimal" value={move.qty} onChange={(event) => setMove({ ...move, qty: event.target.value })} autoFocus /></Field>
              {item.packUnit && item.packSize ? <Field label="In"><Select value={move.unit} onChange={(value) => setMove({ ...move, unit: value, qty: move.type === "ADJUST" ? String(value === item.packUnit ? Math.round((item.current / item.packSize) * 1000) / 1000 : item.current) : move.qty })} options={[[item.unit, item.unit], [item.packUnit, item.packUnit]]} /></Field> : null}
              <Field label="Date"><input type="date" className={input} value={move.date} onChange={(event) => event.target.value && setMove({ ...move, date: event.target.value })} /></Field>
              {move.type !== "ADJUST" ? <Field label="Rate (₹, optional)"><input className={input} inputMode="decimal" value={move.rate} onChange={(event) => setMove({ ...move, rate: event.target.value })} /></Field> : null}
              <Field label="Reason"><input className={input} value={move.reason} onChange={(event) => setMove({ ...move, reason: event.target.value })} placeholder={move.type === "OUT" ? "Damaged, own use…" : ""} /></Field>
              <div className="flex justify-end gap-2 sm:col-span-2">
                <Button variant="outline" onClick={() => setMove(null)}>Cancel</Button>
                <Button disabled={busy} onClick={() => void saveMove()}>{busy ? "Saving…" : "Save"}</Button>
              </div>
            </div>
          ) : null}
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
                <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Entry</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2 text-right">Balance</th><th className="px-2 py-2" /></tr>
              </thead>
              <tbody className="divide-y">
                {data.ledger.map((row) => (
                  <tr key={row.id}>
                    <td className="num px-3 py-2 whitespace-nowrap">{shortDate(row.date)}</td>
                    <td className="max-w-[200px] px-3 py-2">
                      <span className="block font-bold">{row.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {row.voucher ? <a className="underline" href={booksHref({ voucher: row.voucher.id })}>{row.voucher.number} · {row.voucher.party}</a> : row.reason}
                        {row.source === "WHATSAPP" ? " · WhatsApp" : ""}
                      </span>
                    </td>
                    <td className={cn("num px-3 py-2 text-right font-mono text-[13px] font-bold", row.qty > 0 ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300")}>{row.qty > 0 ? "+" : "−"}{qtyWithPack(Math.abs(row.qty), item)}</td>
                    <td className="num px-3 py-2 text-right font-mono text-[13px]">{qtyWithPack(row.balance, item)}</td>
                    <td className="px-2 py-2 text-right">{data.canEdit && !row.voucher ? <Button variant="ghost" size="icon-sm" aria-label="Delete entry" onClick={() => void removeMove(row.id)}><Trash2 /></Button> : null}</td>
                  </tr>
                ))}
                {data.ledger.length === 0 ? <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">No movements yet.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
    </Modal>
  );
}
