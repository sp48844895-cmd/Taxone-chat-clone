"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  ClipboardList,
  MessageCircle,
  ReceiptText,
  ShieldCheck,
  ShoppingBag,
  Store,
  TrendingUp,
  UserPlus,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { api } from "@/components/desk/api";
import { useSession } from "@/components/desk/shell";
import { Page, Panel, StatCard, StatusBadge, inr, kindLabel, shortDate } from "@/components/desk/ui-kit";
import { Button } from "@/components/ui/button";

type Platform = {
  month: string;
  customers: number;
  active: number;
  disabled: number;
  pending: number;
  messagesToday: number;
  inboundToday: number;
  entriesMonth: number;
  days: { day: string; count: number }[];
  activity: { kind: string; title: string; detail: string; at: string }[];
};
type Workspace = {
  month: string;
  sales: { total: number; count: number };
  purchases: { total: number; count: number };
  receipts: { total: number; count: number };
  payments: { total: number; count: number };
  parties: number;
  openEntries: number;
  botNumber: string;
  recent: { id: string; voucherDate: string; kind: string; partyLedger: string; amount: string; status: string; voucherNumber: string }[];
};
type Payload = { scope: "platform" | "workspace"; platform?: Platform; workspace: Workspace };

function monthLabel(month: string): string {
  const date = new Date(month + "-01T00:00:00");
  return date.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + " min ago";
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + " hr ago";
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}

export default function DashboardPage() {
  const session = useSession();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Payload>("/api/dashboard")
        .then(setData)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load the dashboard."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (error) return <Page><p className="text-sm text-destructive">{error}</p></Page>;
  if (!data) return <Page><p className="text-sm text-muted-foreground">Loading dashboard…</p></Page>;
  if (data.scope === "platform" && data.platform) return <PlatformView data={data.platform} />;
  return <WorkspaceView data={data.workspace} firm={session.workspace.name} />;
}

function PlatformView({ data }: { data: Platform }) {
  const peak = Math.max(1, ...data.days.map((day) => day.count));
  const total = data.days.reduce((sum, day) => sum + day.count, 0);
  const icons: Record<string, typeof UserPlus> = { held: UserPlus, approved: CheckCircle2, customer: Store, disabled: Ban, blocked: Ban };
  return (
    <Page wide>
      <div>
        <p className="font-display text-3xl font-bold">Platform overview</p>
        <p className="text-sm text-muted-foreground">Customers, WhatsApp traffic and entries across every firm.</p>
      </div>
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard label="Total Customers" value={String(data.customers)} hint="Firms with their own login" icon={Store} href="/customers" />
        <StatCard label="Active / Disabled" value={data.active + " / " + data.disabled} hint={data.customers ? Math.round((data.active / data.customers) * 100) + "% active" : "No customers yet"} icon={ShieldCheck} tone="info" />
        <StatCard label="Pending Approvals" value={String(data.pending)} hint="Review held numbers →" icon={ClipboardList} tone="warning" href="/approvals" />
        <StatCard label="Messages Today" value={data.messagesToday.toLocaleString("en-IN")} hint={data.inboundToday.toLocaleString("en-IN") + " received from customers"} icon={MessageCircle} tone="whatsapp" />
        <StatCard label="Entries This Month" value={data.entriesMonth.toLocaleString("en-IN")} hint={"Vouchers created in " + monthLabel(data.month)} icon={ReceiptText} />
      </section>
      <section className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <Panel title="Entries over time" subtitle={"Vouchers created across all firms, last 14 days · " + total + " total"}>
          <div className="flex h-56 items-end gap-1.5 px-5 pt-6 pb-2">
            {data.days.map((day) => (
              <div key={day.day} className="group flex h-full flex-1 flex-col items-center justify-end gap-1">
                <span className="num text-[11px] font-bold text-muted-foreground opacity-0 group-hover:opacity-100">{day.count}</span>
                <div className="w-full rounded-t-md bg-primary/85 transition-colors group-hover:bg-primary" style={{ height: Math.max(2, (day.count / peak) * 100) + "%" }} title={day.day + ": " + day.count} />
              </div>
            ))}
          </div>
          <div className="flex gap-1.5 px-5 pb-4">
            {data.days.map((day, index) => (
              <span key={day.day} className="num flex-1 text-center text-[10px] text-muted-foreground">{index % 2 === 0 ? day.day.slice(8) : ""}</span>
            ))}
          </div>
        </Panel>
        <Panel title="Recent activity" subtitle="Approvals and customer accounts">
          <ul className="divide-y">
            {data.activity.map((item, index) => {
              const Icon = icons[item.kind] ?? CheckCircle2;
              return (
                <li key={index} className="flex gap-3 px-5 py-3">
                  <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-secondary-foreground"><Icon className="size-4" /></span>
                  <div className="min-w-0">
                    <p className="text-sm font-bold">{item.title}</p>
                    <p className="text-xs text-muted-foreground">{[item.detail, ago(item.at)].filter(Boolean).join(" · ")}</p>
                  </div>
                </li>
              );
            })}
            {data.activity.length === 0 ? <li className="px-5 py-6 text-sm text-muted-foreground">Nothing yet.</li> : null}
          </ul>
        </Panel>
      </section>
    </Page>
  );
}

function WorkspaceView({ data, firm }: { data: Workspace; firm: string }) {
  const month = monthLabel(data.month);
  return (
    <Page wide>
      <div>
        <p className="font-display text-3xl font-bold">{firm}</p>
        <p className="text-sm text-muted-foreground">Your books for {month}, as entered on WhatsApp and here.</p>
      </div>
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={"Sales (" + month + ")"} value={inr(data.sales.total)} hint={data.sales.count + " invoices"} icon={TrendingUp} />
        <StatCard label={"Purchases (" + month + ")"} value={inr(data.purchases.total)} hint={data.purchases.count + " bills"} icon={ShoppingBag} tone="info" />
        <StatCard label={"Received (" + month + ")"} value={inr(data.receipts.total)} hint={data.receipts.count + " receipts"} icon={ArrowDownLeft} tone="whatsapp" />
        <StatCard label={"Paid (" + month + ")"} value={inr(data.payments.total)} hint={data.payments.count + " payments · " + data.parties + " parties"} icon={ArrowUpRight} tone="warning" />
      </section>
      <section className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <Panel
          title="Recent WhatsApp entries"
          subtitle="Latest vouchers in your books"
          action={<Link href="/books" className="text-sm font-bold text-primary hover:underline">View all books →</Link>}
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
                <tr>
                  <th className="px-5 py-2.5">Date</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">Party</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  <th className="px-5 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.recent.map((row) => (
                  <tr key={row.id} className="hover:bg-surface-low">
                    <td className="num px-5 py-3 whitespace-nowrap">{shortDate(row.voucherDate)}</td>
                    <td className="px-3 py-3">{kindLabel(row.kind)}</td>
                    <td className="px-3 py-3 font-bold"><Link href={"/books?voucher=" + row.id} className="hover:underline">{row.partyLedger}</Link></td>
                    <td className="num px-3 py-3 text-right font-mono text-[13px]">{inr(row.amount, 2)}</td>
                    <td className="px-5 py-3"><StatusBadge status={row.status} /></td>
                  </tr>
                ))}
                {data.recent.length === 0 ? (
                  <tr><td colSpan={5} className="px-5 py-8 text-center text-sm text-muted-foreground">No entries yet. Send your first one on WhatsApp.</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Panel>
        <aside className="rounded-xl border border-whatsapp/30 bg-whatsapp-container p-5 text-on-whatsapp-container">
          <div className="flex items-center gap-2">
            <span className="grid size-9 place-items-center rounded-lg bg-whatsapp text-white"><MessageCircle className="size-5" /></span>
            <div>
              <h2 className="font-display text-xl font-semibold leading-tight">How to add entries on WhatsApp</h2>
              {data.botNumber ? <p className="text-xs">Message the Practiq bot at {data.botNumber}</p> : <p className="text-xs">Message the Practiq bot from your registered number</p>}
            </div>
          </div>
          <dl className="mt-4 grid gap-3 text-sm">
            <div><dt className="text-[11px] font-bold tracking-[0.3px] uppercase opacity-80">Sales</dt><dd className="mt-1 rounded-lg bg-card/70 px-3 py-2 text-foreground">“Ayush Enterprises se 1 lac aaya + 18% GST kal”</dd></div>
            <div><dt className="text-[11px] font-bold tracking-[0.3px] uppercase opacity-80">Purchase</dt><dd className="mt-1 rounded-lg bg-card/70 px-3 py-2 text-foreground">“purchase from Sharma Steel 59,000 inv P22 18%”</dd></div>
            <div><dt className="text-[11px] font-bold tracking-[0.3px] uppercase opacity-80">Payment / Receipt</dt><dd className="mt-1 rounded-lg bg-card/70 px-3 py-2 text-foreground">“Sharma Steel ko 50k diya UPI”</dd></div>
          </dl>
          <p className="mt-3 text-xs">The bot always shows a summary first and saves only when you reply “haan”.{data.openEntries ? " " + data.openEntries + " entry waiting for your reply." : ""}</p>
          <Button render={<Link href="/inbox" />} className="mt-4 w-full bg-whatsapp text-white hover:bg-whatsapp/90">Open WhatsApp Inbox</Button>
        </aside>
      </section>
    </Page>
  );
}
