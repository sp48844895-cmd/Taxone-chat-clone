import { summarizeParties, type LedgerVoucher } from "@/lib/desk/party-ledger";

/** Detailed Hinglish WhatsApp text for report requests: party-wise outstanding, and sale/purchase summaries. */

type V = LedgerVoucher;

const num = (value: unknown) => Number(String(value ?? "").replace(/[,₹\s]/g, "")) || 0;
const rs = (value: number) => "₹" + Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return y && m && d ? d + "-" + m + "-" + y : iso;
};
const gstOf = (v: V) => num(v.cgst) + num(v.sgst) + num(v.igst);
const kindLabel = (k: string) => (k === "SALES" ? "Sale" : k === "PURCHASE" ? "Purchase" : k === "RECEIPT" ? "Receipt" : k === "PAYMENT" ? "Payment" : k);

export function outstandingText(vouchers: V[], from: string, to: string): string {
  const parties = summarizeParties([], vouchers);
  const last = new Map<string, string>();
  for (const v of vouchers) {
    const key = v.partyLedger.trim().toLowerCase();
    if (!last.has(key) || v.voucherDate > last.get(key)!) last.set(key, v.voucherDate);
  }
  const receivable = parties.filter((p) => p.net > 0.004).sort((a, b) => b.net - a.net);
  const payable = parties.filter((p) => p.net < -0.004).sort((a, b) => a.net - b.net);
  const settled = parties.filter((p) => Math.abs(p.net) <= 0.004);
  const totalR = receivable.reduce((s, p) => s + p.net, 0);
  const totalP = payable.reduce((s, p) => s - p.net, 0);
  const lines = ["*Outstanding* (" + dmy(from) + " se " + dmy(to) + ")", ""];
  lines.push("*Lena hai (customers se):* " + rs(totalR));
  if (receivable.length === 0) lines.push("• Koi nahi");
  for (const p of receivable) lines.push("• " + p.name + (p.purchases || p.payments ? " (advance diya)" : "") + " — " + rs(p.net) + "  (last entry " + dmy(last.get(p.name.trim().toLowerCase()) ?? p.lastDate) + ")");
  lines.push("");
  lines.push("*Dena hai (suppliers ko):* " + rs(totalP));
  if (payable.length === 0) lines.push("• Koi nahi");
  for (const p of payable) lines.push("• " + p.name + (p.sales || p.receipts ? " (advance liya)" : "") + " — " + rs(p.net) + "  (last entry " + dmy(last.get(p.name.trim().toLowerCase()) ?? p.lastDate) + ")");
  if (settled.length) lines.push("", "Settled: " + settled.map((p) => p.name).join(", "));
  const net = totalR - totalP;
  lines.push("");
  lines.push("*Net:* " + rs(net) + " " + (net > 0.004 ? "(lena hai)" : net < -0.004 ? "(dena hai)" : "(settled)"));
  lines.push("Parties: " + parties.length + " · Entries: " + vouchers.length);
  lines.push("");
  lines.push("_Sirf aapke khud ke books. Excel aur PDF saath me hai._");
  return lines.join("\n");
}

export function summaryText(kind: "sales" | "purchases" | "gst", vouchers: V[], from: string, to: string): string {
  const list = kind === "sales" ? vouchers.filter((v) => v.kind === "SALES") : kind === "purchases" ? vouchers.filter((v) => v.kind === "PURCHASE") : vouchers.filter((v) => v.kind === "SALES" || v.kind === "PURCHASE");
  const title = kind === "sales" ? "Sales summary" : kind === "purchases" ? "Purchase summary" : "GST summary";
  const taxable = list.reduce((s, v) => s + (num(v.taxable) || num(v.amount) - gstOf(v)), 0);
  const gst = list.reduce((s, v) => s + gstOf(v), 0);
  const grand = list.reduce((s, v) => s + num(v.amount), 0);
  const lines = ["*" + title + "* (" + dmy(from) + " se " + dmy(to) + ")", ""];
  lines.push("Entries: " + list.length);
  lines.push("Taxable: " + rs(taxable));
  lines.push("GST: " + rs(gst));
  lines.push("*Total: " + rs(grand) + "*");
  if (kind === "gst") {
    const sales = list.filter((v) => v.kind === "SALES");
    const purchases = list.filter((v) => v.kind === "PURCHASE");
    const out = sales.reduce((s, v) => s + gstOf(v), 0);
    const inp = purchases.reduce((s, v) => s + gstOf(v), 0);
    lines.push("");
    lines.push("Output GST (sale par): " + rs(out) + " · " + sales.length + " bill");
    lines.push("Input GST (purchase par): " + rs(inp) + " · " + purchases.length + " bill");
    lines.push("*Net GST:* " + rs(out - inp) + (out - inp >= 0 ? " (dena hai)" : " (credit)"));
  } else if (list.length) {
    const byParty = new Map<string, { total: number; count: number }>();
    for (const v of list) {
      const key = v.partyLedger.trim() || "Unknown";
      const item = byParty.get(key) ?? { total: 0, count: 0 };
      item.total += num(v.amount);
      item.count += 1;
      byParty.set(key, item);
    }
    const top = [...byParty].sort((a, b) => b[1].total - a[1].total).slice(0, 5);
    lines.push("");
    lines.push("*Top parties:*");
    for (const [name, item] of top) lines.push("• " + name + " — " + rs(item.total) + " (" + item.count + " entry)");
    const recent = [...list].sort((a, b) => b.voucherDate.localeCompare(a.voucherDate)).slice(0, 3);
    lines.push("");
    lines.push("*Pichhli entries:*");
    for (const v of recent) lines.push("• " + dmy(v.voucherDate) + " " + kindLabel(v.kind) + " " + v.voucherNumber + " · " + v.partyLedger + " · " + rs(num(v.amount)));
  }
  lines.push("");
  lines.push("_Sirf aapke khud ke books. Excel aur PDF saath me hai._");
  return lines.join("\n");
}

export function bankText(bank: { debit: string; credit: string }[], from: string, to: string): string {
  const debit = bank.reduce((s, t) => s + num(t.debit), 0);
  const credit = bank.reduce((s, t) => s + num(t.credit), 0);
  return ["*Bank entries* (" + dmy(from) + " se " + dmy(to) + ")", "", "Entries: " + bank.length, "Money out (debit): " + rs(debit), "Money in (credit): " + rs(credit), "*Net:* " + rs(credit - debit), "", "_Sirf aapke khud ke books. Excel aur PDF saath me hai._"].join("\n");
}

