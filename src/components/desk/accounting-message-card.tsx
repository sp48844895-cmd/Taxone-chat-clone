"use client";

import Link from "next/link";
import { CheckCircle2, FileText, Package, Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import { booksHref } from "@/lib/app-route";
import { parseAccountingMessage } from "@/lib/desk/parse-accounting-message";

import { MessageBody } from "./message-body";

export function AccountingMessageCard({ text }: { text: string; outbound: boolean }) {
  const parsed = parseAccountingMessage(text);
  if (!parsed) {
    return <MessageBody text={text} />;
  }

  const booksLink = parsed.voucherNumber ? booksHref({ q: parsed.voucherNumber }) : booksHref();
  const accent =
    parsed.kind === "saved"
      ? "inbox-acct-card--saved"
      : parsed.kind === "confirm"
        ? "inbox-acct-card--confirm"
        : "inbox-acct-card--neutral";

  return (
    <div className={`inbox-acct-card ${accent}`}>
      <CardHeader kind={parsed.kind} title={parsed.title} voucherKind={parsed.voucherKind} />
      <CardMeta party={parsed.party} amount={parsed.amount} voucherNumber={parsed.voucherNumber} />
      {parsed.items.length > 0 ? (
        <ul className="inbox-acct-items">
          {parsed.items.slice(0, 6).map((item, i) => (
            <li key={i}>{item.replace(/^\*+|\*+$/g, "")}</li>
          ))}
        </ul>
      ) : null}
      {parsed.stockNote ? (
        <p className="inbox-acct-stock">
          <Package className="size-3.5 shrink-0 opacity-80" aria-hidden />
          <span>{parsed.stockNote}</span>
        </p>
      ) : null}
      {parsed.paymentNote ? <p className="inbox-acct-note">{parsed.paymentNote}</p> : null}
      {parsed.kind === "confirm" ? (
        <div className="inbox-acct-actions">
          <span className="inbox-acct-hint">
            <Pencil className="size-3.5" aria-hidden />
            Reply on WhatsApp to confirm or edit
          </span>
        </div>
      ) : (
        <div className="inbox-acct-actions">
            <Button render={<Link href={booksLink} />} variant="outline" size="sm" className="inbox-acct-btn">
              <FileText className="size-3.5" />
              View voucher
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="inbox-acct-btn"
              type="button"
              disabled
              title="Ask on WhatsApp: pdf bhejo"
            >
              Send PDF
            </Button>
        </div>
      )}
      {parsed.lines.length > 8 ? (
        <details className="inbox-acct-details">
          <summary>Full message</summary>
          <div className="inbox-acct-details-body">
            <MessageBody text={text} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

function CardHeader({ kind, title, voucherKind }: { kind: string; title: string; voucherKind?: string }) {
  return (
    <div className="inbox-acct-head">
      <span className="inbox-acct-icon" aria-hidden>
        {kind === "saved" ? <CheckCircle2 className="size-4 text-whatsapp" /> : <FileText className="size-4 text-primary" />}
      </span>
      <div className="min-w-0">
        <p className="inbox-acct-title">{title}</p>
        {voucherKind && voucherKind !== title ? <p className="inbox-acct-sub">{voucherKind}</p> : null}
      </div>
    </div>
  );
}

function CardMeta({ party, amount, voucherNumber }: { party?: string; amount?: string; voucherNumber?: string }) {
  if (!party && !amount && !voucherNumber) return null;
  return (
    <dl className="inbox-acct-meta">
      {party ? (
        <>
          <dt>Party</dt>
          <dd>{party}</dd>
        </>
      ) : null}
      {voucherNumber ? (
        <>
          <dt>Invoice</dt>
          <dd className="font-mono">{voucherNumber}</dd>
        </>
      ) : null}
      {amount ? (
        <>
          <dt>Amount</dt>
          <dd className="inbox-acct-amount">₹{amount}</dd>
        </>
      ) : null}
    </dl>
  );
}
