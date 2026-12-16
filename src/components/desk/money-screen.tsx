"use client";

import { ArrowDownCircle, ArrowUpCircle, Download, Paperclip, Pencil, Plus, Scale, Tags, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "cn";

import { api } from "./api";
import { detailsText } from "@/lib/money/details";
import { Page, Panel, StatCard, inr, shortDate } from "./ui-kit";

type MoneyType = "INCOME" | "EXPENSE";
type Entry = { id: string; clientId: string; clientName: string; type: MoneyType; amount: number; category: string; date: string; mode: string; party: string; notes: string; source: string; hasFile: boolean; reference: string; bankName: string; bankType: string };
type Payload = {
  clients: { id: string; name: string }[];
  clientId: string;
  range: { from: string; to: string };
  canEdit: boolean;
  modes: string[];
  categories: Record<MoneyType, string[]>;
  custom: { id: string; clientId: string; type: MoneyType; name: string }[];
  summary: {
    income: number;
    expense: number;
    net: number;
    incomeCount: number;
    expenseCount: number;
    byCategory: Record<MoneyType, { name: string; amount: number; count: number }[]>;
  };
  series: { key: string; label: string; income: number; expense: number }[];
  total: number;
  entries: Entry[];
};
type Form = { id?: string; clientId: string; type: MoneyType; amount: string; category: string; newCategory: string; date: string; mode: string; party: string; notes: string; reference: string; bankName: string; bankType: string };
const BANK_TYPE_OPTIONS: [string, string][] = [["", "Not sure"], ["Cheque", "Cheque"], ["NEFT", "NEFT"], ["RTGS", "RTGS"], ["IMPS", "IMPS"], ["Transfer", "Transfer / Online"], ["Card", "Card"]];
const INPUT = "h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground";

const NEW_CATEGORY = "__new__";

function indiaToday(): string {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function quickRange(kind: "month" | "last" | "fy" | "30" | "all"): { from: string; to: string } {
  const today = indiaToday();
  const [year, month] = today.split("-").map(Number) as [number, number];
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  if (kind === "month") return { from: today.slice(0, 8) + "01", to: today };
  if (kind === "last") return { from: iso(new Date(Date.UTC(year, month - 2, 1))), to: iso(new Date(Date.UTC(year, month - 1, 0))) };
  if (kind === "fy") return { from: (month >= 4 ? year : year - 1) + "-04-01", to: today };
  if (kind === "30") return { from: iso(new Date(Date.parse(today + "T00:00:00Z") - 29 * 86400000)), to: today };
  return { from: "2000-01-01", to: today };
}

export function MoneyScreen({ preset }: { preset?: MoneyType }) {
  const [clientId, setClientId] = useState("");
  const [type, setType] = useState<string>(preset ?? "");
  const [range, setRange] = useState(() => quickRange("month"));
  const [category, setCategory] = useState("");
  const [mode, setMode] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [showCategories, setShowCategories] = useState(false);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (clientId) params.set("clientId", clientId);
    if (type) params.set("type", type);
    params.set("from", range.from);
    params.set("to", range.to);
    if (category) params.set("category", category);
    if (mode) params.set("mode", mode);
    if (q.trim()) params.set("q", q.trim());
    return params.toString();
  }, [clientId, type, range, category, mode, q]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Payload>("/api/money?" + query)
        .then((next) => {
          setData(next);
          setError(null);
        })
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load entries."));
    }, q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, q, reload]);

  const activeClient = clientId || data?.clientId || "";
  const categoryOptions = useMemo(() => {
    if (!data) return [];
    const list = type === "INCOME" ? data.categories.INCOME : type === "EXPENSE" ? data.categories.EXPENSE : [...data.categories.EXPENSE, ...data.categories.INCOME];
    return [...new Set(list)];
  }, [data, type]);

  function openNew(kind: MoneyType) {
    const fallback = data?.clients.length === 1 ? data.clients[0]!.id : "";
    setForm({ clientId: activeClient || fallback, type: kind, amount: "", category: data?.categories[kind][0] ?? "", newCategory: "", date: indiaToday(), mode: "Cash", party: "", notes: "", reference: "", bankName: "", bankType: "" });
  }

  function openEdit(entry: Entry) {
    setForm({ id: entry.id, clientId: entry.clientId, type: entry.type, amount: String(entry.amount), category: entry.category, newCategory: "", date: entry.date, mode: entry.mode, party: entry.party, notes: entry.notes, reference: entry.reference ?? "", bankName: entry.bankName ?? "", bankType: entry.bankType ?? "" });
  }

  async function save() {
    if (!form) return;
    const amount = Number(form.amount.replace(/[,₹\s]/g, ""));
    const chosen = form.category === NEW_CATEGORY ? form.newCategory.trim() : form.category;
    if (!form.clientId) return toast.error("Choose a client first.");
    if (!Number.isFinite(amount) || amount <= 0) return toast.error("Enter an amount above zero.");
    if (!chosen) return toast.error("Choose or type a category.");
    setSaving(true);
    try {
      const body = { type: form.type, amount, category: chosen, date: form.date, mode: form.mode, party: form.party, notes: form.notes, reference: form.mode === "Cash" ? "" : form.reference, bankName: form.mode === "Bank" ? form.bankName : "", bankType: form.mode === "Bank" ? form.bankType : "" };
      if (form.id) await api("/api/money/" + form.id, { method: "PUT", body: JSON.stringify(body) });
      else await api("/api/money", { method: "POST", body: JSON.stringify({ ...body, clientId: form.clientId }) });
      toast.success(form.id ? "Entry updated." : "Entry saved.");
      setForm(null);
      setReload((value) => value + 1);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: Entry) {
    if (!window.confirm("Delete this " + (entry.type === "INCOME" ? "income" : "expense") + " of " + inr(entry.amount, 2) + "?")) return;
    try {
      await api("/api/money/" + entry.id, { method: "DELETE" });
      toast.success("Entry deleted.");
      setReload((value) => value + 1);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not delete.");
    }
  }

  if (error && !data) return <Page><p className="text-sm text-destructive">{error}</p></Page>;
  const s = data?.summary;
  const multiClient = (data?.clients.length ?? 0) > 1;
  const exportBase = "/api/money?" + query;
  const chartMax = Math.max(1, ...(data?.series ?? []).map((item) => Math.max(item.income, item.expense)));
  const breakdownType: MoneyType = type === "INCOME" ? "INCOME" : "EXPENSE";
  const breakdown = s?.byCategory[breakdownType] ?? [];
  const breakdownTotal = breakdownType === "INCOME" ? s?.income ?? 0 : s?.expense ?? 0;

  return (
    <Page wide>
      <section className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        {!preset ? (
          <div className="flex rounded-lg border p-0.5">
            {([["", "All"], ["INCOME", "Income"], ["EXPENSE", "Expense"]] as const).map(([value, label]) => (
              <button key={label} type="button" onClick={() => { setType(value); setCategory(""); }} className={cn("h-8 rounded-md px-3 text-sm font-bold", type === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>{label}</button>
            ))}
          </div>
        ) : null}
        {multiClient ? <Field label="Client"><Select value={clientId} onChange={setClientId} options={[["", "All clients"], ...(data?.clients ?? []).map((client) => [client.id, client.name] as [string, string])]} /></Field> : null}
        <Field label="From"><input type="date" className="h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={range.from} onChange={(event) => event.target.value && setRange({ ...range, from: event.target.value })} /></Field>
        <Field label="To"><input type="date" className="h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={range.to} onChange={(event) => event.target.value && setRange({ ...range, to: event.target.value })} /></Field>
        <Field label="Category"><Select value={category} onChange={setCategory} options={[["", "All categories"], ...categoryOptions.map((name) => [name, name] as [string, string])]} /></Field>
        <Field label="Mode"><Select value={mode} onChange={setMode} options={[["", "All modes"], ...(data?.modes ?? ["Cash", "UPI", "Bank"]).map((item) => [item, item] as [string, string])]} /></Field>
        <Field label="Search"><input className="h-9 w-40 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" placeholder="Party, note or UTR / ref" value={q} onChange={(event) => setQ(event.target.value)} /></Field>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" render={<a href={exportBase + "&format=csv"} />}><Download />CSV</Button>
          <Button variant="outline" render={<a href={exportBase + "&format=xlsx"} />}><Download />Excel</Button>
          {data?.canEdit ? <Button variant="outline" onClick={() => setShowCategories(true)}><Tags />Categories</Button> : null}
          {data?.canEdit && preset !== "EXPENSE" ? <Button variant={preset === "INCOME" ? "default" : "outline"} onClick={() => openNew("INCOME")}><Plus />Income</Button> : null}
          {data?.canEdit && preset !== "INCOME" ? <Button onClick={() => openNew("EXPENSE")}><Plus />Expense</Button> : null}
        </div>
        <div className="flex w-full flex-wrap gap-1.5">
          {([["month", "This month"], ["last", "Last month"], ["30", "Last 30 days"], ["fy", "This FY"], ["all", "All time"]] as const).map(([kind, label]) => {
            const next = quickRange(kind);
            const active = next.from === range.from && next.to === range.to;
            return <button key={kind} type="button" onClick={() => setRange(next)} className={cn("rounded-full border px-3 py-1 text-xs font-bold", active ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted")}>{label}</button>;
          })}
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Income" value={inr(s?.income ?? 0)} hint={(s?.incomeCount ?? 0) + " entries"} icon={ArrowDownCircle} tone="primary" />
        <StatCard label="Expense" value={inr(s?.expense ?? 0)} hint={(s?.expenseCount ?? 0) + " entries"} icon={ArrowUpCircle} tone="warning" />
        <StatCard label={(s?.net ?? 0) >= 0 ? "Net profit" : "Net loss"} value={inr(Math.abs(s?.net ?? 0))} hint={s && s.income > 0 ? "Expense is " + Math.round((s.expense / s.income) * 100) + "% of income" : "Income minus expense"} icon={Scale} tone="info" />
        <StatCard label="Entries" value={String(data?.total ?? 0)} hint={shortDate(range.from) + " – " + shortDate(range.to)} icon={Tags} tone="whatsapp" />
      </section>

      <section className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Panel title="Income vs expense" subtitle={(data?.series.length ?? 0) > 0 && (data?.series[0]?.key.length ?? 0) === 7 ? "By month" : "By day"}>
          <div className="overflow-x-auto px-5 py-4">
            <div className="flex h-48 min-w-full items-end gap-1" style={{ minWidth: Math.max(320, (data?.series.length ?? 0) * 22) }}>
              {(data?.series ?? []).map((item) => (
                <div key={item.key} className="flex h-full min-w-[18px] flex-1 flex-col items-center justify-end gap-1" title={item.label + ": income " + inr(item.income) + ", expense " + inr(item.expense)}>
                  <div className="flex h-full w-full items-end justify-center gap-0.5">
                    <div className="w-1/2 max-w-4 rounded-t bg-emerald-500" style={{ height: (item.income / chartMax) * 100 + "%" }} />
                    <div className="w-1/2 max-w-4 rounded-t bg-rose-500" style={{ height: (item.expense / chartMax) * 100 + "%" }} />
                  </div>
                  <span className="text-[10px] whitespace-nowrap text-muted-foreground">{item.label.split(" ")[0]}</span>
                </div>
              ))}
            </div>
            <p className="mt-3 flex gap-4 text-xs text-muted-foreground"><span><span className="mr-1 inline-block size-2.5 rounded-sm bg-emerald-500" />Income</span><span><span className="mr-1 inline-block size-2.5 rounded-sm bg-rose-500" />Expense</span></p>
          </div>
        </Panel>
        <Panel title={breakdownType === "INCOME" ? "Income by category" : "Expense by category"}>
          <ul className="grid gap-3 px-5 py-4">
            {breakdown.slice(0, 8).map((item) => (
              <li key={item.name} className="grid gap-1 text-sm">
                <div className="flex justify-between gap-2"><span className="truncate font-bold">{item.name}</span><span className="num font-mono text-[13px]">{inr(item.amount)}</span></div>
                <div className="h-2 rounded-full bg-muted"><div className={cn("h-2 rounded-full", breakdownType === "INCOME" ? "bg-emerald-500" : "bg-rose-500")} style={{ width: (breakdownTotal ? (item.amount / breakdownTotal) * 100 : 0) + "%" }} /></div>
              </li>
            ))}
            {breakdown.length === 0 ? <li className="text-sm text-muted-foreground">No entries in this period.</li> : null}
          </ul>
        </Panel>
      </section>

      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
              <tr>
                <th className="px-5 py-3">Date</th>
                <th className="px-3 py-3">Type</th>
                <th className="px-3 py-3">Category</th>
                <th className="px-3 py-3">Party / Notes</th>
                <th className="px-3 py-3">Mode</th>
                <th className="px-3 py-3 text-right">Amount</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data?.entries.map((entry) => (
                <tr key={entry.id} className="hover:bg-surface-low">
                  <td className="num px-5 py-3 whitespace-nowrap">{shortDate(entry.date)}</td>
                  <td className="px-3 py-3"><span className={cn("rounded-full px-2 py-0.5 text-xs font-bold", entry.type === "INCOME" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-rose-500/15 text-rose-700 dark:text-rose-300")}>{entry.type === "INCOME" ? "Income" : "Expense"}</span></td>
                  <td className="px-3 py-3 font-bold">{entry.category}</td>
                  <td className="max-w-[320px] px-3 py-3">
                    <span className="block truncate">{entry.party || <span className="text-muted-foreground">—</span>}</span>
                    {entry.notes ? <span className="block truncate text-xs text-muted-foreground">{entry.notes}</span> : null}
                    {multiClient ? <span className="block text-xs text-muted-foreground">{entry.clientName}</span> : null}
                  </td>
                  <td className="px-3 py-3">{entry.mode}{detailsText(entry.mode, entry) ? <span className="block text-xs text-muted-foreground">{detailsText(entry.mode, entry)}</span> : null}{entry.source === "WHATSAPP" ? <span className="ml-1 text-xs text-muted-foreground">· WhatsApp</span> : null}</td>
                  <td className={cn("num px-3 py-3 text-right font-mono text-[13px] font-bold", entry.type === "INCOME" ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300")}>{entry.type === "INCOME" ? "+" : "−"}{inr(entry.amount, 2)}</td>
                  <td className="px-5 py-3">
                    <div className="flex justify-end gap-1">
                      {entry.hasFile ? <Button variant="ghost" size="icon-sm" aria-label="Open bill" render={<a href={"/api/money/" + entry.id + "/file"} target="_blank" rel="noreferrer" />}><Paperclip /></Button> : null}
                      {data.canEdit ? <Button variant="ghost" size="icon-sm" aria-label="Edit" onClick={() => openEdit(entry)}><Pencil /></Button> : null}
                      {data.canEdit ? <Button variant="ghost" size="icon-sm" aria-label="Delete" onClick={() => void remove(entry)}><Trash2 /></Button> : null}
                    </div>
                  </td>
                </tr>
              ))}
              {data && data.entries.length === 0 ? <tr><td colSpan={7} className="px-5 py-10 text-center text-muted-foreground">No entries for these filters. Customers can add them on WhatsApp, e.g. “petrol 500” or “aaj 5000 salary aayi”.</td></tr> : null}
              {!data ? <tr><td colSpan={7} className="px-5 py-10 text-center text-muted-foreground">Loading…</td></tr> : null}
            </tbody>
          </table>
        </div>
        {data && data.total > data.entries.length ? <p className="border-t bg-surface-low px-5 py-3 text-xs text-muted-foreground">Showing the latest {data.entries.length} of {data.total} entries. Export to see all.</p> : null}
      </section>

      {form ? (
        <Modal title={(form.id ? "Edit " : "Add ") + (form.type === "INCOME" ? "income" : "expense")} onClose={() => setForm(null)}>
          <div className="grid gap-3">
            <div className="flex rounded-lg border p-0.5">
              {(["EXPENSE", "INCOME"] as const).map((value) => (
                <button key={value} type="button" onClick={() => setForm({ ...form, type: value, category: data?.categories[value].includes(form.category) ? form.category : data?.categories[value][0] ?? "" })} className={cn("h-8 flex-1 rounded-md text-sm font-bold", form.type === value ? (value === "INCOME" ? "bg-emerald-600 text-white" : "bg-rose-600 text-white") : "text-muted-foreground hover:bg-muted")}>{value === "INCOME" ? "Income" : "Expense"}</button>
              ))}
            </div>
            {!form.id && multiClient ? <Field label="Client"><Select value={form.clientId} onChange={(value) => setForm({ ...form, clientId: value })} options={[["", "Choose client"], ...(data?.clients ?? []).map((client) => [client.id, client.name] as [string, string])]} /></Field> : null}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount (₹)"><input inputMode="decimal" autoFocus className="h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="500" /></Field>
              <Field label="Date"><input type="date" className="h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Category">
                <Select value={form.category} onChange={(value) => setForm({ ...form, category: value })} options={[...[...new Set([...(data?.categories[form.type] ?? []), ...(form.category && form.category !== NEW_CATEGORY ? [form.category] : [])])].map((name) => [name, name] as [string, string]), [NEW_CATEGORY, "+ New category…"]]} />
              </Field>
              <Field label="Mode"><Select value={form.mode} onChange={(value) => setForm({ ...form, mode: value })} options={(data?.modes ?? ["Cash", "UPI", "Bank"]).map((item) => [item, item] as [string, string])} /></Field>
            </div>
            {form.mode === "UPI" ? (
              <Field label="UPI txn / UTR no. (optional)"><input className={INPUT} maxLength={40} value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} placeholder="e.g. 412345678901" /></Field>
            ) : null}
            {form.mode === "Bank" ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Bank type (optional)"><Select value={form.bankType} onChange={(value) => setForm({ ...form, bankType: value })} options={BANK_TYPE_OPTIONS} /></Field>
                  <Field label="Cheque / Ref no. (optional)"><input className={INPUT} maxLength={40} value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} placeholder="e.g. 004512" /></Field>
                </div>
                <Field label="Bank name (optional)"><input className={INPUT} maxLength={60} value={form.bankName} onChange={(event) => setForm({ ...form, bankName: event.target.value })} placeholder="e.g. SBI" /></Field>
              </>
            ) : null}
            {form.category === NEW_CATEGORY ? <Field label="New category name"><input className="h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={form.newCategory} onChange={(event) => setForm({ ...form, newCategory: event.target.value })} placeholder="e.g. Gym" /></Field> : null}
            <Field label="Party (optional)"><input className="h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={form.party} onChange={(event) => setForm({ ...form, party: event.target.value })} placeholder="Shop, person or firm" /></Field>
            <Field label="Notes (optional)"><textarea className="min-h-16 rounded-lg border bg-card px-2 py-1.5 text-sm font-normal text-foreground" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></Field>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
              <Button disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
            </div>
          </div>
        </Modal>
      ) : null}

      {showCategories && data ? <CategoryManager data={data} clientId={activeClient} onClose={() => setShowCategories(false)} onChanged={() => setReload((value) => value + 1)} /> : null}
    </Page>
  );
}

function CategoryManager({ data, clientId, onClose, onChanged }: { data: Payload; clientId: string; onClose: () => void; onChanged: () => void }) {
  const [owner, setOwner] = useState(clientId || (data.clients.length === 1 ? data.clients[0]!.id : ""));
  const [type, setType] = useState<MoneyType>("EXPENSE");
  const [name, setName] = useState("");
  const custom = data.custom.filter((item) => !owner || item.clientId === owner);

  async function add() {
    if (!owner) return toast.error("Choose a client first.");
    try {
      await api("/api/money/categories", { method: "POST", body: JSON.stringify({ clientId: owner, type, name }) });
      toast.success("Category added.");
      setName("");
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not add.");
    }
  }

  async function rename(id: string, current: string) {
    const next = window.prompt("New name for " + current, current);
    if (!next || next.trim() === current) return;
    try {
      await api("/api/money/categories/" + id, { method: "PUT", body: JSON.stringify({ name: next }) });
      toast.success("Category renamed. Its entries were updated.");
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not rename.");
    }
  }

  async function remove(id: string, current: string, kind: MoneyType) {
    if (!window.confirm("Delete " + current + "? Its entries move to " + (kind === "INCOME" ? "Other Income" : "Other Expense") + ".")) return;
    try {
      const result = await api<{ moved: number }>("/api/money/categories/" + id, { method: "DELETE" });
      toast.success("Category deleted" + (result.moved ? ", " + result.moved + " entries moved." : "."));
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not delete.");
    }
  }

  return (
    <Modal title="Categories" onClose={onClose}>
      <div className="grid gap-4">
        {data.clients.length > 1 ? <Field label="Client"><Select value={owner} onChange={setOwner} options={[["", "Choose client"], ...data.clients.map((client) => [client.id, client.name] as [string, string])]} /></Field> : null}
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Type"><Select value={type} onChange={(value) => setType(value as MoneyType)} options={[["EXPENSE", "Expense"], ["INCOME", "Income"]]} /></Field>
          <Field label="New category"><input className="h-9 w-44 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Gym" /></Field>
          <Button onClick={() => void add()} disabled={name.trim().length < 2}><Plus />Add</Button>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-bold text-muted-foreground">Your categories</p>
          <ul className="divide-y rounded-lg border">
            {custom.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span><span className="font-bold">{item.name}</span> <span className="text-xs text-muted-foreground">{item.type === "INCOME" ? "Income" : "Expense"}</span></span>
                <span className="flex gap-1">
                  <Button variant="ghost" size="icon-sm" aria-label="Rename" onClick={() => void rename(item.id, item.name)}><Pencil /></Button>
                  <Button variant="ghost" size="icon-sm" aria-label="Delete" onClick={() => void remove(item.id, item.name, item.type)}><Trash2 /></Button>
                </span>
              </li>
            ))}
            {custom.length === 0 ? <li className="px-3 py-2 text-sm text-muted-foreground">No custom categories yet.</li> : null}
          </ul>
        </div>
        <div className="grid gap-2 text-xs text-muted-foreground">
          <p><span className="font-bold text-foreground">Built-in expense:</span> {data.categories.EXPENSE.filter((item) => !data.custom.some((own) => own.name === item)).join(", ")}</p>
          <p><span className="font-bold text-foreground">Built-in income:</span> {data.categories.INCOME.filter((item) => !data.custom.some((own) => own.name === item)).join(", ")}</p>
        </div>
      </div>
    </Modal>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-xl border bg-card p-5 shadow-xl" onClick={(event) => event.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold">{title}</h2>
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X /></Button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid gap-1 text-xs font-bold text-muted-foreground">{label}{children}</label>;
}

export function Select({ value, onChange, options }: { value: string; onChange: (value: string) => void; options: [string, string][] }) {
  return (
    <select className="h-9 min-w-36 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map(([id, label]) => <option key={id || label} value={id}>{label}</option>)}
    </select>
  );
}
