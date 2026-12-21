/** A GST tax invoice built from a saved voucher, for the screen, print and the PDF the bot sends. */

export type InvoiceParty = { name: string; gstin: string; phone: string; email: string; address?: string };

export type InvoiceInput = {
  voucher: {
    kind: string;
    voucherNumber: string;
    voucherDate: string;
    partyLedger: string;
    amount: string;
    taxable: string;
    cgst: string;
    sgst: string;
    igst: string;
    gstin: string;
    status: string;
    source: string;
    accountLedger: string;
    dueDate?: string;
    shipTo?: string;
  };
  lines: { description: string; modelName?: string; hsn: string; quantity: string; rate: string; amount: string; gstRate: string }[];
  seller: InvoiceParty;
  buyer: InvoiceParty | null;
  bank?: { bankName: string; bankAccount: string; bankIfsc: string; upiId: string } | null;
  /** Receipts (sale) or payments (purchase) taken against this bill at bill time. */
  received?: number;
};

export type InvoiceItem = { index: number; description: string; hsn: string; quantity: string; rate: string; taxable: number; cgst: number; sgst: number; igst: number; amount: number };

export type InvoiceModel = {
  title: string;
  number: string;
  date: string;
  kind: string;
  seller: InvoiceParty & { initials: string; stateCode: string; stateName: string };
  buyer: InvoiceParty & { stateCode: string; stateName: string };
  placeOfSupply: string;
  interState: boolean;
  rate: number;
  items: InvoiceItem[];
  totals: { taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; grand: number };
  /** Advance / part payment taken against the bill, and what is still due. Null when nothing was taken. */
  paid: { label: string; amount: number; balance: number } | null;
  amountInWords: string;
  statusLabel: string;
  generatedFromWhatsapp: boolean;
  dueDate: string;
  shipTo: string;
  bank: { bankName: string; bankAccount: string; bankIfsc: string; upiId: string } | null;
  /** UPI QR modules (true = dark), set on the server when a UPI id exists. */
  upiQr: boolean[][] | null;
  upiLink: string;
};

const STATES: Record<string, string> = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana", "07": "Delhi",
  "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
  "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh",
  "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra & Nagar Haveli and Daman & Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman & Nicobar Islands", "36": "Telangana",
  "37": "Andhra Pradesh", "38": "Ladakh",
};

export function stateFromGstin(gstin: string): { code: string; name: string } {
  const code = /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : "";
  return { code, name: STATES[code] ?? "" };
}

function money(value: string | number | null | undefined): number {
  const amount = Number(String(value ?? "").replace(/[,₹\s]/g, ""));
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigits(value: number): string {
  if (value < 20) return ONES[value]!;
  return (TENS[Math.floor(value / 10)]! + " " + ONES[value % 10]!).trim();
}

function threeDigits(value: number): string {
  const hundred = Math.floor(value / 100);
  const rest = value % 100;
  return [hundred ? ONES[hundred] + " Hundred" : "", rest ? twoDigits(rest) : ""].filter(Boolean).join(" ");
}

/** Indian grouping: crore, lakh, thousand. 118000 -> "Rupees One Lakh Eighteen Thousand Only". */
export function amountInWords(amount: number): string {
  const rupees = Math.floor(Math.abs(amount));
  const paise = Math.round((Math.abs(amount) - rupees) * 100);
  const parts: string[] = [];
  let rest = rupees;
  const crore = Math.floor(rest / 10000000);
  rest %= 10000000;
  const lakh = Math.floor(rest / 100000);
  rest %= 100000;
  const thousand = Math.floor(rest / 1000);
  rest %= 1000;
  if (crore) parts.push((crore > 99 ? amountInWords(crore).replace(/^Rupees | Only$/g, "") : twoDigits(crore)) + " Crore");
  if (lakh) parts.push(twoDigits(lakh) + " Lakh");
  if (thousand) parts.push(twoDigits(thousand) + " Thousand");
  if (rest) parts.push(threeDigits(rest));
  const words = parts.join(" ") || "Zero";
  return "Rupees " + words + (paise ? " and " + twoDigits(paise) + " Paise" : "") + " Only";
}

export function initials(name: string): string {
  const words = name.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "P") + (words[1]?.[0] ?? "")).toUpperCase();
}

const TITLES: Record<string, string> = { SALES: "Tax Invoice", PURCHASE: "Purchase Bill", PAYMENT: "Payment Voucher", RECEIPT: "Receipt Voucher" };
const STATUS: Record<string, string> = { PUSHED: "Saved", QUEUED: "Saved", DRAFT: "Draft", FAILED: "Failed" };

export function buildInvoice(input: InvoiceInput): InvoiceModel {
  const { voucher } = input;
  const grandRaw = money(voucher.amount);
  const cgst = money(voucher.cgst);
  const sgst = money(voucher.sgst);
  const igst = money(voucher.igst);
  const tax = round2(cgst + sgst + igst);
  const taxable = money(voucher.taxable) || round2(grandRaw - tax);
  const rate = taxable > 0 ? Math.round((tax / taxable) * 1000) / 10 : 0;
  const lineRows = input.lines.length ? input.lines : [{ description: voucher.partyLedger, hsn: "", quantity: "", rate: "", amount: String(taxable), gstRate: String(rate) }];
  const lineTotal = lineRows.reduce((sum, line) => sum + money(line.amount), 0) || 1;
  const items = lineRows.map((line, index) => {
    const share = money(line.amount) / lineTotal;
    const itemTaxable = round2(taxable * share);
    const itemCgst = round2(cgst * share);
    const itemSgst = round2(sgst * share);
    const itemIgst = round2(igst * share);
    return {
      index: index + 1,
      description: ((line.description && line.description !== voucher.partyLedger ? line.description : TITLES[voucher.kind] === "Tax Invoice" ? "Goods / services as per order" : line.description || voucher.partyLedger) + (line.modelName ? " (Model: " + line.modelName + ")" : "")),
      hsn: line.hsn,
      quantity: line.quantity,
      rate: line.rate,
      taxable: itemTaxable,
      cgst: itemCgst,
      sgst: itemSgst,
      igst: itemIgst,
      amount: round2(itemTaxable + itemCgst + itemSgst + itemIgst),
    };
  });
  const exact = round2(taxable + tax);
  const grand = Math.round(grandRaw || exact);
  const sellerState = stateFromGstin(input.seller.gstin);
  const buyerGstin = input.buyer?.gstin || (voucher.gstin && voucher.gstin !== "UNREGISTERED" ? voucher.gstin : "");
  const buyerState = stateFromGstin(buyerGstin);
  const buyer = { name: voucher.partyLedger, gstin: buyerGstin, phone: input.buyer?.phone ?? "", email: input.buyer?.email ?? "", address: input.buyer?.address ?? "" };
  const place = buyerState.name || sellerState.name;
  return {
    title: TITLES[voucher.kind] ?? "Voucher",
    number: voucher.voucherNumber,
    date: voucher.voucherDate,
    kind: voucher.kind,
    seller: { ...input.seller, initials: initials(input.seller.name), stateCode: sellerState.code, stateName: sellerState.name },
    buyer: { ...buyer, stateCode: buyerState.code, stateName: buyerState.name },
    placeOfSupply: place ? place + (buyerState.code || sellerState.code ? " (" + (buyerState.code || sellerState.code) + ")" : "") : "",
    interState: igst > 0,
    rate,
    items,
    totals: { taxable, cgst, sgst, igst, roundOff: round2(grand - exact), grand },
    paid: paidOf(voucher.kind, input.received ?? 0, grand),
    amountInWords: amountInWords(grand),
    statusLabel: STATUS[voucher.status] ?? voucher.status,
    generatedFromWhatsapp: voucher.source === "WHATSAPP" || voucher.source === "PASTE",
    dueDate: voucher.dueDate ?? "",
    shipTo: (voucher.shipTo ?? "").trim(),
    bank: bankOf(input.bank),
    upiQr: null,
    upiLink: "",
  };
}

export function paidOf(kind: string, received: number, grand: number): InvoiceModel["paid"] {
  const amount = round2(Math.min(Math.max(received, 0), grand));
  if (amount <= 0 || (kind !== "SALES" && kind !== "PURCHASE")) return null;
  return { label: kind === "PURCHASE" ? "Paid" : "Received", amount, balance: round2(grand - amount) };
}

export function bankOf(bank: InvoiceInput["bank"]): InvoiceModel["bank"] {
  if (!bank) return null;
  const clean = { bankName: bank.bankName.trim(), bankAccount: bank.bankAccount.trim(), bankIfsc: bank.bankIfsc.trim().toUpperCase(), upiId: bank.upiId.trim() };
  return clean.bankName || clean.bankAccount || clean.bankIfsc || clean.upiId ? clean : null;
}

/** upi://pay link for the QR: payee VPA, payee name, exact amount and invoice number. */
export function upiLink(upiId: string, payee: string, amount: number, number: string): string {
  const params = new URLSearchParams({ pa: upiId, pn: payee, am: amount.toFixed(2), cu: "INR", tn: "Invoice " + number });
  return "upi://pay?" + params.toString();
}

export function formatInr(value: number): string {
  return value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function displayInvoiceDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  if (!year || !month || !day) return iso;
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return day + " " + (names[Number(month) - 1] ?? month) + " " + year;
}
