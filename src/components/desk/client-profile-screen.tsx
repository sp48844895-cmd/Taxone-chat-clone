"use client";

import Link from "next/link";
import { ArrowLeft, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { appHref, inboxHref, booksHref } from "@/lib/app-route";
import { balanceLabel } from "@/lib/desk/party-ledger";
import { partyKindLabel } from "@/lib/desk/party-kind";
import type { ClientProfileLedgerRow, ClientProfileView } from "@/lib/types";
import { formatListTime } from "@/lib/format";

import { api } from "./api";
import { MessageBody } from "./message-body";
import { Page, Panel, StatCard, StatusBadge, inr, kindLabel, shortDate } from "./ui-kit";
import { ArrowUpRight, Receipt, ShoppingCart, Wallet, ArrowDownLeft } from "lucide-react";

function LedgerTable({ rows, empty }: { rows: ClientProfileLedgerRow[]; empty: string }) {
  if (!rows || rows.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <div className="table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Type</th>
            <th>Voucher</th>
            <th className="text-right">Amount</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="text-xs">{shortDate(row.date)}</td>
              <td>{kindLabel(row.kind)}</td>
              <td className="font-mono text-xs">
                <Link href={booksHref({ voucher: row.id })} className="text-primary hover:underline">
                  {row.number || "Open"}
                </Link>
              </td>
              <td className="text-right font-mono text-xs">
                {row.debit ? inr(row.debit, 2) : row.credit ? inr(row.credit, 2) : "—"}
              </td>
              <td>
                <StatusBadge status={row.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ClientProfileScreen({
  clientId,
  ledgerId,
  onBack,
}: {
  clientId: string;
  ledgerId: string;
  onBack: () => void;
}) {
  const [data, setData] = useState<ClientProfileView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const q = new URLSearchParams({ clientId, ledgerId });
      api<ClientProfileView>(`/api/clients/profile?${q.toString()}`)
        .then(setData)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load profile."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [clientId, ledgerId]);

  if (error) {
    return (
      <Page>
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="size-4" /> Back
        </Button>
        <p className="mt-4 text-sm text-destructive">{error}</p>
      </Page>
    );
  }

  if (!data) {
    return (
      <Page>
        <p className="text-sm text-muted-foreground">Loading profile…</p>
      </Page>
    );
  }

  const title = data.party?.name ?? data.desk.name;
  const closing = data.ledger?.closing ?? 0;
  const party = data.party;

  return (
    <Page wide>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <Button variant="outline" size="icon" onClick={onBack} aria-label="Back to clients">
            <ArrowLeft />
          </Button>
          <ProfileHeader title={title} data={data} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" render={<Link href={inboxHref(data.desk.id)} />}>
            <MessageCircle className="size-4" />
            WhatsApp thread
          </Button>
        </div>
      </div>

      {party ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <StatCard label="Sales" value={inr(party.sales, 2)} icon={Receipt} />
          <StatCard label="Purchase" value={inr(party.purchases, 2)} icon={ShoppingCart} tone="info" />
          <StatCard label="Payments" value={inr(party.payments, 2)} icon={Wallet} tone="warning" />
          <StatCard label="Receipts" value={inr(party.receipts, 2)} icon={ArrowDownLeft} />
          <StatCard
            label={balanceLabel(closing) === "Settled" ? "Balance" : balanceLabel(closing)}
            value={inr(Math.abs(closing), 2)}
            hint={`${party.entries} entries${party.lastDate ? ` · last ${shortDate(party.lastDate)}` : ""}`}
            icon={ArrowUpRight}
            tone={closing < -0.004 ? "warning" : "primary"}
          />
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Contact" subtitle="GSTIN, phone, and desk notes">
          <dl className="grid gap-3 px-4 py-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium text-muted-foreground">Party type</dt>
              <dd className="mt-0.5">{party ? partyKindLabel(party.partyKind) : "WhatsApp contact"}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">Books desk</dt>
              <dd className="mt-0.5">{data.desk.name}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">Phone</dt>
              <dd className="mt-0.5">{party?.phone || data.desk.phoneDisplay}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">GSTIN</dt>
              <dd className="mt-0.5 font-mono text-xs">{party?.gstin || data.desk.gstin || "—"}</dd>
            </div>
            {party?.email ? (
              <div>
                <dt className="text-xs font-medium text-muted-foreground">Email</dt>
                <dd className="mt-0.5">{party.email}</dd>
              </div>
            ) : null}
            {data.desk.notes ? (
              <div className="sm:col-span-2">
                <dt className="text-xs font-medium text-muted-foreground">Notes</dt>
                <dd className="mt-0.5 whitespace-pre-wrap">{data.desk.notes}</dd>
              </div>
            ) : null}
          </dl>
        </Panel>

        <Panel title="WhatsApp" subtitle="Recent messages with this desk number">
          <div className="max-h-80 space-y-3 overflow-y-auto px-4 py-4">
            {data.messages.length === 0 ? (
              <p className="text-sm text-muted-foreground">No messages yet. Open the thread to chat.</p>
            ) : (
              data.messages.slice(-25).map((message) => (
                <div key={message.id} className={message.direction === "INBOUND" ? "" : "text-right"}>
                  <p className="text-[10px] text-muted-foreground">{formatListTime(message.createdAt)}</p>
                  <div
                    className={
                      "inline-block max-w-[95%] rounded-lg px-3 py-2 text-sm " +
                      (message.direction === "INBOUND" ? "bg-surface-low" : "bg-primary/15")
                    }
                  >
                    <MessageBody text={message.body} buttonReply={message.buttonReply} />
                  </div>
                </div>
              ))
            )}
          </div>
        </Panel>
      </div>

      {data.relatedParties.length > 0 ? (
        <Panel title="Parties on this desk" subtitle="Billing customers and suppliers linked to the same WhatsApp books">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th className="text-right">Balance</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.relatedParties.map((row) => (
                  <tr key={row.rowKey}>
                    <td>{row.name}</td>
                    <td>{partyKindLabel(row.partyKind)}</td>
                    <td className="text-right font-mono text-xs">
                      {row.balanceStatus === "settled" ? "—" : inr(Math.abs(row.net), 2)}
                      {row.balanceStatus === "receivable" ? " Dr" : row.balanceStatus === "payable" ? " Cr" : ""}
                    </td>
                    <td>
                      <Link
                        href={appHref("clients", "profile", { clientId: row.clientId, ledgerId: row.ledgerId })}
                        className="text-xs text-primary hover:underline"
                      >
                        View
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}

      {party && data.salesRows ? (
        <Panel title="Sales & invoices" subtitle="Sales vouchers for this party">
          <LedgerTable rows={data.salesRows} empty="No sales recorded for this party yet." />
        </Panel>
      ) : null}

      {party && data.purchaseRows ? (
        <Panel title="Purchases" subtitle="Purchase vouchers from this supplier">
          <LedgerTable rows={data.purchaseRows} empty="No purchases recorded for this party yet." />
        </Panel>
      ) : null}

      {party && data.paymentRows ? (
        <Panel title="Payments & receipts" subtitle="Money in and out">
          <LedgerTable rows={data.paymentRows} empty="No payments or receipts yet." />
        </Panel>
      ) : null}

      {party && data.ledger ? (
        <Panel title="Full ledger" subtitle="Running balance (Dr = receivable, Cr = payable)">
          <LedgerTable rows={data.ledger.rows} empty="No ledger entries." />
          <p className="border-t px-4 py-3 text-sm text-muted-foreground">
            Closing: <span className="font-mono font-medium text-foreground">{inr(Math.abs(data.ledger.closing), 2)}</span> · {balanceLabel(data.ledger.closing)}
          </p>
        </Panel>
      ) : null}
    </Page>
  );
}

function ProfileHeader({ title, data }: { title: string; data: ClientProfileView }) {
  const party = data.party;
  return (
    <div>
      <h1 className="page-title">{title}</h1>
      <p className="page-subtitle">
        {[party ? partyKindLabel(party.partyKind) : "WhatsApp contact", data.desk.phoneDisplay, party?.gstin ? `GSTIN ${party.gstin}` : null]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {data.desk.unreadCount > 0 ? (
        <Badge variant="secondary" className="mt-1">
          {data.desk.unreadCount} unread in inbox
        </Badge>
      ) : null}
    </div>
  );
}