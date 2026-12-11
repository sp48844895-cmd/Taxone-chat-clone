"use client";

import { AlertTriangle, History, Plus, Search, UserPlus } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { inr } from "@/components/desk/ui-kit";

type Row = {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  gstin: string;
  phone: string;
  email: string;
  sales: number;
  purchases: number;
  payments: number;
  receipts: number;
  net: number;
  entries: number;
  lastDate: string;
};
type Payload = { clients: { id: string; name: string }[]; parties: Row[] };
type Filter = "all" | "receivable" | "payable" | "missing";
type Form = { name: string; gstin: string; phone: string; email: string; type: "Debtor" | "Creditor" };

export const partyHref = (row: { id: string; clientId: string; name: string }) => "/parties/" + encodeURIComponent(row.id || "name:" + row.clientId + ":" + encodeURIComponent(row.name));

const EMPTY: Form = { name: "", gstin: "", phone: "", email: "", type: "Debtor" };
const PAGE_SIZE = 10;
const missing = (row: Row) => !row.gstin || row.gstin === "UNREGISTERED" || !row.phone;
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
const partyType = (row: Row) => (row.net < -0.004 || (!(row.net > 0.004) && row.purchases > row.sales) ? "Creditor" : "Debtor");
const phoneLabel = (phone: string) => {
  const digits = phone.replace(/[^\d]/g, "");
  return digits.length === 12 && digits.startsWith("91") ? "+91 " + digits.slice(2, 7) + " " + digits.slice(7) : phone;
};

const inputClass = "w-full rounded-lg bg-surface-low px-3 py-2 text-sm text-foreground ring-1 ring-border placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary";

export default function PartiesPage() {
  const [clientId, setClientId] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [form, setForm] = useState<Form>(EMPTY);
  const [editing, setEditing] = useState<Row | null>(null);
  const [formClient, setFormClient] = useState("");
  const [duplicate, setDuplicate] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Payload>("/api/parties/summary" + (clientId ? "?clientId=" + clientId : ""))
        .then(setData)
        .catch((caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not load parties."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [clientId, reload]);

  const all = useMemo(() => data?.parties ?? [], [data]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter((row) => {
        if (q && ![row.name, row.gstin, row.phone, row.email].some((value) => (value ?? "").toLowerCase().includes(q))) return false;
        if (filter === "receivable" && !(row.net > 0.004)) return false;
        if (filter === "payable" && !(row.net < -0.004)) return false;
        if (filter === "missing" && !missing(row)) return false;
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [all, query, filter]);

  const totals = useMemo(() => {
    const receivable = all.filter((row) => row.net > 0.004);
    const payable = all.filter((row) => row.net < -0.004);
    const registered = all.filter((row) => row.gstin && row.gstin !== "UNREGISTERED").length;
    return {
      count: all.length,
      registered,
      receivable: receivable.reduce((sum, row) => sum + row.net, 0),
      receivableCount: receivable.length,
      payable: payable.reduce((sum, row) => sum - row.net, 0),
      payableCount: payable.length,
      missing: all.filter(missing).length,
    };
  }, [all]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const shown = rows.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);
  const multi = (data?.clients.length ?? 0) > 1;
  const targetClient = editing?.clientId || formClient || clientId || (data?.clients.length === 1 ? data.clients[0]!.id : "");

  function reset() {
    setForm(EMPTY);
    setEditing(null);
    setDuplicate("");
  }

  function startEdit(row: Row) {
    setEditing(row);
    setForm({ name: row.name, gstin: row.gstin === "UNREGISTERED" ? "" : row.gstin, phone: row.phone, email: row.email ?? "", type: partyType(row) });
    setDuplicate("");
    document.getElementById("party-form")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function save(decision?: "update" | "new") {
    if (!form.name.trim()) return;
    if (!targetClient) {
      toast.error("Choose a client first.");
      return;
    }
    setSaving(true);
    try {
      const body = { clientId: targetClient, name: form.name, gstin: form.gstin, phone: form.phone, email: form.email, decision };
      if (editing?.id) {
        await api("/api/parties/" + editing.id, { method: "PUT", body: JSON.stringify({ name: form.name, gstin: form.gstin, phone: form.phone, email: form.email }) });
      } else {
        await api("/api/parties", { method: "POST", body: JSON.stringify(body) });
      }
      toast.success(editing ? "Party updated." : "Party saved.");
      reset();
      setReload((n) => n + 1);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not save the party.";
      if (message.startsWith("Duplicate")) setDuplicate(message.replace(/ Choose update, new, or cancel\.$/, "."));
      else toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  const tab = (key: Filter, label: string) => (
    <button
      key={key}
      type="button"
      role="tab"
      aria-selected={filter === key}
      onClick={() => { setFilter(key); setPage(0); }}
      className={"rounded-lg px-3 py-1.5 text-xs font-bold " + (filter === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-surface-container")}
    >
      {label}
    </button>
  );

  const kpi = "flex flex-col gap-1 rounded-lg border bg-card p-4";
  const kpiLabel = "text-[11px] font-bold text-muted-foreground";
  const kpiValue = "font-display text-[28px] font-semibold leading-9 tabular-nums";
  const kpiHint = "text-xs text-muted-foreground";

  return (
    <div className="flex w-full flex-col gap-6 p-4 lg:p-6">
      <section aria-label="Party summary" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className={kpi}>
          <span className={kpiLabel}>Total Parties</span>
          <p className={kpiValue}>{totals.count}</p>
          <span className={kpiHint}>{totals.registered} GST-registered · {totals.count - totals.registered} unregistered</span>
        </div>
        <div className={kpi}>
          <span className={kpiLabel}>Receivables (Debtors)</span>
          <p className={kpiValue + " text-primary"}>{inr(totals.receivable)}</p>
          <span className={kpiHint}>Across {totals.receivableCount} active customer{totals.receivableCount === 1 ? "" : "s"}</span>
        </div>
        <div className={kpi}>
          <span className={kpiLabel}>Payables (Creditors)</span>
          <p className={kpiValue}>{inr(totals.payable)}</p>
          <span className={kpiHint}>Across {totals.payableCount} supplier{totals.payableCount === 1 ? "" : "s"}</span>
        </div>
        <div className={kpi}>
          <span className={kpiLabel}>Missing GSTIN / Phone</span>
          <p className={kpiValue + " text-warning"}>{totals.missing} part{totals.missing === 1 ? "y" : "ies"}</p>
          <span className={kpiHint}>Needs review before GSTR-1</span>
        </div>
      </section>

      <section className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        <div className="overflow-hidden rounded-lg border bg-card xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b p-4">
            <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Party filters">
              {tab("all", "All (" + totals.count + ")")}
              {tab("receivable", "Receivables")}
              {tab("payable", "Payables")}
              {tab("missing", "Missing Info")}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
                <input type="search" className="h-8 w-56 rounded-lg bg-surface-low pl-8 pr-2 text-sm ring-1 ring-border" placeholder="Search party, GSTIN, phone..." value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} />
              </span>
              {multi ? (
                <select aria-label="Client" className="h-8 rounded-lg bg-surface-low px-2 text-xs ring-1 ring-border" value={clientId} onChange={(event) => { setClientId(event.target.value); setPage(0); }}>
                  <option value="">All clients</option>
                  {data?.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
                </select>
              ) : null}
              <button type="button" onClick={reset} className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:opacity-90">
                <UserPlus className="size-[18px]" />
                Add Party
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead className="border-b bg-surface-low">
                <tr className="text-xs font-bold text-muted-foreground">
                  <th scope="col" className="px-2 py-2.5">Party</th>
                  <th scope="col" className="px-2 py-2.5">GSTIN</th>
                  <th scope="col" className="px-2 py-2.5">Phone</th>
                  <th scope="col" className="px-2 py-2.5 text-right">Sale / Purch.</th>
                  <th scope="col" className="px-2 py-2.5 text-right">Pay. / Rcpt.</th>
                  <th scope="col" className="px-2 py-2.5 text-right">Balance</th>
                  <th scope="col" className="px-2 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {shown.map((row) => {
                  const incomplete = missing(row);
                  const type = partyType(row);
                  return (
                    <tr key={row.clientId + row.name} className={"hover:bg-surface-low " + (editing && editing.clientId === row.clientId && editing.name === row.name ? "bg-surface-low" : "")}>
                      <td className="px-2 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <div className={"flex size-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold " + (incomplete ? "bg-warning-container text-on-warning-container" : "bg-secondary text-secondary-foreground")}>
                            {initials(row.name)}
                          </div>
                          <div className="min-w-0">
                            <Link href={partyHref(row)} className="block truncate text-sm font-bold hover:text-primary hover:underline">{row.name}</Link>
                            <span className="block text-xs text-muted-foreground">
                              {!row.id ? "From WhatsApp" : type}{multi ? " · " + row.clientName : ""}{row.entries ? " · " + row.entries + " entr" + (row.entries === 1 ? "y" : "ies") : ""}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 font-mono text-[11px]">
                        {row.gstin && row.gstin !== "UNREGISTERED" ? row.gstin : <span className="inline-flex items-center rounded-full bg-warning-container px-2 py-0.5 font-sans text-[11px] font-bold text-on-warning-container">No GSTIN</span>}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 font-mono text-[11px] text-muted-foreground">
                        {row.phone ? phoneLabel(row.phone) : <span className="font-sans">No phone</span>}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right font-mono text-xs tabular-nums">
                        <span className="block">{row.sales ? inr(row.sales) : "—"}</span>
                        <span className="block text-muted-foreground">{row.purchases ? inr(row.purchases) : "—"}</span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right font-mono text-xs tabular-nums">
                        <span className="block">{row.payments ? inr(row.payments) : "—"}</span>
                        <span className="block text-muted-foreground">{row.receipts ? inr(row.receipts) : "—"}</span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right">
                        <span className={"font-mono text-[13px] tabular-nums " + (row.net > 0.004 ? (incomplete ? "" : "text-primary") : row.net < -0.004 ? "text-warning" : "")}>{inr(Math.abs(row.net))}</span>
                        <span className="block text-xs text-muted-foreground">{row.net > 0.004 ? "Receivable" : row.net < -0.004 ? "Payable" : "Settled"}</span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Link href={partyHref(row)} title="History" aria-label={"History of " + row.name} className="inline-flex items-center rounded-lg border px-2 py-1 hover:bg-surface-container">
                            <History className="size-3.5" />
                          </Link>
                          <button
                            type="button"
                            onClick={() => startEdit(row)}
                            className={"rounded-lg px-2 py-1 text-[11px] font-bold " + (incomplete ? "bg-warning-container text-on-warning-container" : "border hover:bg-surface-container")}
                          >
                            {incomplete ? "Complete" : "Edit"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {data && rows.length === 0 ? <tr><td colSpan={7} className="px-5 py-10 text-center text-sm text-muted-foreground">No parties match.</td></tr> : null}
                {!data ? <tr><td colSpan={7} className="px-5 py-10 text-center text-sm text-muted-foreground">Loading…</td></tr> : null}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t px-4 py-2">
            <span className="text-xs text-muted-foreground">Showing {rows.length ? current * PAGE_SIZE + 1 : 0}–{Math.min(rows.length, current * PAGE_SIZE + PAGE_SIZE)} of {rows.length} parties</span>
            <div className="flex items-center gap-1">
              <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="rounded-lg border bg-surface-low px-3 py-1 text-xs font-bold text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60">Previous</button>
              <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="rounded-lg border bg-card px-3 py-1 text-xs font-bold hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-60">Next</button>
            </div>
          </div>
        </div>

        <aside id="party-form" aria-label="Add or edit party" className="flex flex-col gap-4 rounded-lg border bg-card p-6 xl:col-span-4">
          <div className="flex items-start justify-between gap-2 border-b pb-4">
            <div>
              <h2 className="text-lg font-bold">{editing ? "Edit Party" : "Add / Edit Party"}</h2>
              <p className="mt-1 text-xs text-muted-foreground">Duplicate GSTIN, phone, or email asks before overwriting.</p>
            </div>
            <span className="inline-flex shrink-0 items-center rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-bold text-secondary-foreground">{editing ? "Editing" : "New"}</span>
          </div>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {multi && !editing ? (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-bold">Client</span>
                <select className={inputClass} value={formClient || clientId} onChange={(event) => setFormClient(event.target.value)}>
                  <option value="">Choose a client</option>
                  {data?.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
                </select>
              </label>
            ) : null}
            <label className="flex flex-col gap-1">
              <span className="text-xs font-bold">Party Name</span>
              <input className={inputClass} required placeholder="e.g. Verma Builders" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-bold">GSTIN or Unregistered</span>
              <input className={inputClass + " font-mono uppercase placeholder:normal-case"} placeholder="27AAACV8821K1Z9 or leave blank" value={form.gstin} onChange={(event) => setForm({ ...form, gstin: event.target.value })} />
            </label>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-1">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-bold">Phone Number</span>
                <input type="tel" className={inputClass + " font-mono"} placeholder="+91 98114 30921" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-bold">Email Address</span>
                <input type="email" className={inputClass} placeholder="accounts@party.in" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
              </label>
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-bold">Party Ledger Type</span>
              <select className={inputClass} value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value as Form["type"] })}>
                <option value="Debtor">Sundry Debtor (Customer)</option>
                <option value="Creditor">Sundry Creditor (Supplier)</option>
              </select>
            </label>

            {duplicate ? (
              <div className="flex flex-col gap-2 rounded-lg bg-warning-container p-4 text-on-warning-container">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-5 shrink-0" />
                  <div>
                    <p className="text-sm font-bold">Duplicate match detected</p>
                    <p className="mt-0.5 text-xs">{duplicate} Choose how to proceed:</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button type="button" onClick={() => void save("update")} className="rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground">{editing ? "Merge into existing" : "Update existing"}</button>
                  <button type="button" onClick={() => void save("new")} className="rounded-lg border bg-card px-3 py-1.5 text-xs font-bold text-foreground">Create new</button>
                </div>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 border-t pt-4">
              <button type="button" onClick={reset} className="rounded-lg border px-4 py-2 text-sm font-bold hover:bg-surface-container">Cancel</button>
              <button type="submit" disabled={saving || !form.name.trim()} className="inline-flex items-center gap-1 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground hover:opacity-90 disabled:opacity-60">
                {editing ? null : <Plus className="size-4" />}
                {editing ? "Update party" : "Save party"}
              </button>
            </div>
          </form>
        </aside>
      </section>
    </div>
  );
}
