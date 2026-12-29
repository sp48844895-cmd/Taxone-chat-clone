import type { VoucherKind } from "@/lib/tally/mapping";

export type SummaryLanguage = "HINGLISH" | "HINDI" | "ENGLISH";

export type PostedBill = {
  number: string;
  date: string;
  party: string;
  gstin: string;
  kind: VoucherKind;
  taxable: string;
  taxes: { ledger: string; amount: string }[];
  total: string;
};

export type CreatedMaster = {
  kind: string;
  name: string;
  parent: string;
};

export type NamedNote = {
  label: string;
};

export type PostingSummaryInput = {
  language: SummaryLanguage;
  bill: PostedBill | null;
  created: CreatedMaster[];
  skipped: NamedNote[];
  review: NamedNote[];
  rejected: NamedNote[];
};

export function postingSummary(input: PostingSummaryInput): string {
  const lines: string[] = [];
  lines.push(headline(input.language, input.bill));
  if (input.bill) {
    lines.push(`Invoice No: ${input.bill.number} | Date: ${displayDate(input.bill.date)}`);
    lines.push(`Party: ${input.bill.party}`);
    if (input.bill.gstin) {
      lines.push(`GSTIN: ${input.bill.gstin}`);
    }
    lines.push(amountLine(input.bill));
    lines.push(`Voucher type: ${voucherTypeLabel(input.bill.kind)}`);
  }
  lines.push(mastersLine(input.language, input.created));
  lines.push(listLine(input.language, "skipped", input.skipped));
  lines.push(listLine(input.language, "review", input.review));
  if (input.rejected.length > 0) {
    lines.push(listLine(input.language, "rejected", input.rejected));
  }
  return lines.filter((line) => line.length > 0).join("\n");
}

export function displayDate(value: string): string {
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    return `${iso[3]}-${iso[2]}-${iso[1]}`;
  }
  const tally = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (tally) {
    return `${tally[3]}-${tally[2]}-${tally[1]}`;
  }
  return value;
}

export function formatInr(amount: string): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) {
    return amount;
  }
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
  return `₹${formatted}`;
}

export function voucherTypeLabel(kind: VoucherKind): string {
  switch (kind) {
    case "SALES":
      return "Sales";
    case "PURCHASE":
      return "Purchase";
    case "PAYMENT":
      return "Payment";
    case "RECEIPT":
      return "Receipt";
    case "CONTRA":
      return "Contra";
    case "CREDIT_NOTE":
      return "Credit Note";
    case "DEBIT_NOTE":
      return "Debit Note";
    case "JOURNAL":
      return "Journal";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

export function templateDetails(input: PostingSummaryInput): string {
  const parts = [
    input.bill ? `Voucher type: ${voucherTypeLabel(input.bill.kind)}` : "",
    mastersLine(input.language, input.created),
    listLine(input.language, "skipped", input.skipped),
    listLine(input.language, "review", input.review),
  ].filter((line) => line.length > 0);
  return parts.join(" ").slice(0, 900);
}

function headline(language: SummaryLanguage, bill: PostedBill | null): string {
  switch (language) {
    case "ENGLISH":
      return bill ? "✅ Your bill has been added in Tally." : "✅ Tally has been updated.";
    case "HINDI":
      return bill ? "✅ आपका बिल Tally में जुड़ गया।" : "✅ Tally अपडेट हो गया।";
    case "HINGLISH":
      return bill ? "✅ Aapka bill Tally me add ho gaya!" : "✅ Tally update ho gaya.";
    default: {
      const exhaustive: never = language;
      return exhaustive;
    }
  }
}

function amountLine(bill: PostedBill): string {
  const taxes = bill.taxes.filter((tax) => tax.amount && Number(tax.amount) > 0);
  const parts = [];
  if (bill.taxable) {
    parts.push(`Taxable: ${formatInr(bill.taxable)}`);
  }
  for (const tax of taxes) {
    parts.push(`${tax.ledger}: ${formatInr(tax.amount)}`);
  }
  parts.push(`Total: ${formatInr(bill.total)}`);
  return parts.join(" | ");
}

function mastersLine(language: SummaryLanguage, created: CreatedMaster[]): string {
  const ledgers = created.filter((item) => item.kind === "LEDGER");
  const others = created.filter((item) => item.kind !== "LEDGER");
  const lines: string[] = [];
  if (ledgers.length > 0) {
    const text = ledgers.map((item) => masterLabel(item)).join(", ");
    lines.push(language === "ENGLISH" ? `New ledgers: ${text}` : `Naye ledger banaye: ${text}`);
  }
  if (others.length > 0) {
    const text = others.map((item) => masterLabel(item)).join(", ");
    lines.push(language === "ENGLISH" ? `New masters: ${text}` : `Naye master: ${text}`);
  }
  if (lines.length === 0) {
    return language === "ENGLISH" ? "New masters: none" : "Naye master: koi nahi";
  }
  return lines.join("\n");
}

function masterLabel(item: CreatedMaster): string {
  if (item.kind === "LEDGER") {
    return item.parent ? `${item.name} (${item.parent})` : item.name;
  }
  switch (item.kind) {
    case "COMPANY":
      return `Company ${item.name}`;
    case "UNIT":
      return `Unit ${item.name}`;
    case "STOCKITEM":
      return `Stock item ${item.name}`;
    case "VOUCHERTYPE":
      return `Voucher type ${item.name}`;
    case "VOUCHER":
      return `Voucher ${item.name}`;
    default:
      return `${item.kind} ${item.name}`;
  }
}

function listLine(language: SummaryLanguage, kind: "skipped" | "review" | "rejected", items: NamedNote[]): string {
  const text = items.length > 0 ? items.map((item) => item.label).join(", ") : language === "ENGLISH" ? "none" : "koi nahi";
  if (language === "ENGLISH") {
    switch (kind) {
      case "skipped":
        return `Skipped duplicates: ${text}`;
      case "review":
        return `Held for review: ${text}`;
      case "rejected":
        return `Tally rejected: ${text}`;
      default: {
        const exhaustive: never = kind;
        return exhaustive;
      }
    }
  }
  switch (kind) {
    case "skipped":
      return `Skip (duplicate): ${text}`;
    case "review":
      return `Review me rakha: ${text}`;
    case "rejected":
      return `Tally ne reject kiya: ${text}`;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}
