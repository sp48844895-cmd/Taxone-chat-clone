export type ParsedAccountingMessage = {
  kind: "saved" | "confirm" | "stock" | "other";
  title: string;
  voucherKind?: string;
  party?: string;
  amount?: string;
  voucherNumber?: string;
  items: string[];
  stockNote?: string;
  paymentNote?: string;
  lines: string[];
};

const SAVED = /✅\s*(Sale|Purchase|Receipt|Payment|Credit Note|Debit Note|Contra|Journal)\s+save ho gayi?/i;
const SAVED_ALT = /✅\s*(.+?)\s+ban gay[aa]/i;
const CONFIRM = /Entry check kar lijiye|🧾/i;
const AMOUNT = /₹\s*([0-9,]+(?:\.\d{1,2})?)/;
const VOUCHER_NO = /\b((?:SAL|PUR|RCT|PMT|CN|DN|CNT|JRN)-\d+)\b/i;

export function parseAccountingMessage(body: string): ParsedAccountingMessage | null {
  const text = body.trim();
  if (!text) return null;

  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const joined = lines.join(" ");

  if (CONFIRM.test(text)) {
    const typeLine = lines.find((l) => /^\*?Type:/i.test(l) || /^Type:/i.test(l));
    const partyLine = lines.find((l) => /^Party:/i.test(l));
    const totalLine = lines.find((l) => /\*?Total:/i.test(l) || /^Amount:/i.test(l));
    const items = lines.filter((l) => /^Item:/i.test(l) || /^•/.test(l) || /\d+\s*(kg|pcs|bag|box)/i.test(l));
    return {
      kind: "confirm",
      title: "Entry confirmation",
      voucherKind: typeLine?.replace(/^\*?Type:\s*/i, "").replace(/\*$/g, "").trim(),
      party: partyLine?.replace(/^Party:\s*/i, "").trim(),
      amount: totalLine?.match(AMOUNT)?.[1] ?? totalLine?.replace(/^.*?:\s*/, ""),
      items,
      lines,
    };
  }

  const savedMatch = SAVED.exec(joined) ?? SAVED_ALT.exec(joined);
  if (savedMatch || /save ho gay/i.test(joined)) {
    const head = savedMatch?.[1] ?? "Voucher";
    const inline = /:\s*([^,]+),\s*₹\s*([0-9,]+(?:\.\d{1,2})?)/i.exec(joined);
    const party = inline?.[1]?.trim() ?? lines.find((l) => /^Party:/i.test(l))?.replace(/^Party:\s*/i, "");
    const amount = inline?.[2] ?? joined.match(AMOUNT)?.[1];
    const voucherNumber = joined.match(VOUCHER_NO)?.[1];
    const itemsLine = lines.find((l) => /^Items?:/i.test(l));
    const items = itemsLine
      ? [itemsLine.replace(/^Items?:\s*/i, "")]
      : lines.filter((l) => /×|@|x\s*₹/i.test(l));
    const stockLine =
      lines.find((l) => /^📦|^Stock:/i.test(l)) ??
      lines.find((l) => /Stock:/i.test(l) && /→|->/i.test(l));
    const paymentNote = lines.find((l) => /Received abhi|Paid abhi|Udhaar|Baaki:/i.test(l));

    return {
      kind: "saved",
      title: `${head} saved`,
      voucherKind: head,
      party,
      amount,
      voucherNumber,
      items,
      stockNote: stockLine?.replace(/^📦\s*/, ""),
      paymentNote,
      lines,
    };
  }

  if (/Stock:\s*/i.test(joined) && AMOUNT.test(joined)) {
    return {
      kind: "stock",
      title: "Stock update",
      amount: joined.match(AMOUNT)?.[1],
      items: lines.filter((l) => /Stock:|Items?:/i.test(l)),
      lines,
    };
  }

  return null;
}