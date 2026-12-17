import { NextResponse } from "next/server";
import * as XLSX from "xlsx";

import { balanceLabel } from "@/lib/desk/party-ledger";
import { inrPdf, reportPdf } from "@/lib/pdf/report-pdf";
import { viewerFrom } from "@/server/access";
import { handle, requireAuth } from "@/server/http";
import { partyLedger } from "@/server/party-ledger";

const KIND: Record<string, string> = { SALES: "Sale", PURCHASE: "Purchase", PAYMENT: "Payment", RECEIPT: "Receipt", CONTRA: "Contra" };
const amt = (value: number) => (value ? inrPdf(value).replace("Rs. ", "") : "-");
const bal = (value: number) => inrPdf(Math.abs(value)).replace("Rs. ", "") + (value > 0.004 ? " Dr" : value < -0.004 ? " Cr" : "");

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind") || "";
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const from = day.test(url.searchParams.get("from") ?? "") ? url.searchParams.get("from")! : "";
    const to = day.test(url.searchParams.get("to") ?? "") ? url.searchParams.get("to")! : "";
    const full = await partyLedger(auth.ctx.workspace.id, viewerFrom(auth.ctx), decodeURIComponent(id));
    // Date-wise: the balance carried in from before "from", the rows inside the dates, and the balance on "to".
    const before = from ? full.rows.filter((row) => row.date < from) : [];
    const opening = before.length ? before[before.length - 1]!.balance : 0;
    const upto = to ? full.rows.filter((row) => row.date <= to) : full.rows;
    const dated = full.rows.filter((row) => (!from || row.date >= from) && (!to || row.date <= to));
    const sum = (k: string, field: "debit" | "credit") => dated.filter((row) => row.kind === k).reduce((total, row) => total + row[field], 0);
    const ledger = from || to
      ? {
          ...full,
          closing: upto.length ? upto[upto.length - 1]!.balance : 0,
          party: { ...full.party, sales: sum("SALES", "debit"), purchases: sum("PURCHASE", "credit"), payments: sum("PAYMENT", "debit"), receipts: sum("RECEIPT", "credit"), entries: dated.length, lastDate: dated.length ? dated[dated.length - 1]!.date : "" },
        }
      : full;
    const rows = kind ? dated.filter((row) => row.kind === kind) : dated;
    const format = url.searchParams.get("format");
    const safe = ledger.party.name.replace(/[^A-Za-z0-9-_]+/g, "_");
    if (format === "xlsx") {
      const sheet = XLSX.utils.aoa_to_sheet([
        [ledger.client.name + " - Party ledger: " + ledger.party.name],
        ["GSTIN", ledger.party.gstin || "Unregistered", "Phone", ledger.party.phone || ""],
        [],
        ...(from || to ? [["Period", (from || "start") + " to " + (to || "today"), "Opening", "", "", "", opening]] : []),
        ["Date", "Type", "Voucher No.", "Debit", "Credit", "GST", "Balance"],
        ...rows.map((row) => [row.date, KIND[row.kind] ?? row.kind, row.number, row.debit || "", row.credit || "", row.gst || "", row.balance]),
        [],
        ["Closing", balanceLabel(ledger.closing), "", "", "", "", Math.abs(ledger.closing)],
      ]);
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, "Ledger");
      const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
      return new NextResponse(new Uint8Array(bytes), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": "attachment; filename=" + safe + "-ledger.xlsx" } });
    }
    if (format === "pdf") {
      const p = ledger.party;
      const pdf = reportPdf({
        firm: ledger.client.name,
        gstin: ledger.client.gstin ?? "",
        title: "Party Ledger",
        subtitle: p.name + (p.gstin ? "  |  GSTIN: " + p.gstin : "  |  Unregistered") + (p.phone ? "  |  " + p.phone : ""),
        period: from || to ? (from || "start") + " to " + (to || "today") + "  |  Opening " + bal(opening) : rows.length ? rows[0]!.date + " to " + rows[rows.length - 1]!.date : "",
        kpis: [
          { label: "Sales", value: inrPdf(p.sales) },
          { label: "Purchases", value: inrPdf(p.purchases) },
          { label: "Payments", value: inrPdf(p.payments) },
          { label: "Receipts", value: inrPdf(p.receipts) },
          { label: balanceLabel(ledger.closing) === "Settled" ? "Balance" : balanceLabel(ledger.closing), value: inrPdf(Math.abs(ledger.closing)) },
        ],
        columns: [
          { label: "Date", width: 66, mono: true },
          { label: "Type", width: 60 },
          { label: "Voucher No.", width: 76, mono: true },
          { label: "Debit", width: 76, align: "right" },
          { label: "Credit", width: 76, align: "right" },
          { label: "GST", width: 62, align: "right" },
          { label: "Balance", width: 90, align: "right" },
        ],
        rows: rows.map((row) => [row.date, KIND[row.kind] ?? row.kind, row.number, amt(row.debit), amt(row.credit), amt(row.gst), bal(row.balance)]),
        totals: ["", "", "Closing balance", "", "", "", bal(ledger.closing)],
        note: "Dr = party owes us (lena hai). Cr = we owe the party (dena hai).",
      });
      return new NextResponse(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": "inline; filename=" + safe + "-ledger.pdf" } });
    }
    return NextResponse.json({ ...ledger, rows, opening, from, to });
  });
}
