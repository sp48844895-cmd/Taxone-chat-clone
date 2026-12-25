import { GOLD_ASSISTANT_EXAMPLES } from "./accounting-assistant";

export type FewShotFlow = "voucher" | "stock" | "money" | "report" | "confirm";

export type FewShotExample = {
  id: string;
  flow: FewShotFlow;
  input: string;
  output: Record<string, unknown>;
  note?: string;
};

export type StockItemSummary = {
  name: string;
  unit?: string;
  packUnit?: string | null;
  packSize?: number | null;
  aliases?: string[];
};

export type WorkspaceAiContext = {
  parties?: string[];
  stockItems?: StockItemSummary[];
  units?: string[];
  recentMessages?: { from: "customer" | "bot"; text: string }[];
  ragSnippets?: string[];
};

/**
 * Centralized Hinglish + typo few-shot registry shared across all AI flows
 * (voucher/purchase/sales, stock, income/expense money, reports, and confirmations).
 */
export const FEW_SHOT_EXAMPLES: readonly FewShotExample[] = [
  // ---------- VOUCHER / SALE / PURCHASE / RECEIPT / PAYMENT ----------
  {
    id: "v-purchase-item-no-party",
    flow: "voucher",
    input: "mai 5000kg cement kharida hu",
    output: { intent: "purchase", party: null, items: [{ name: "cement", qty: 5000, unit: "kg" }], amount: null, payment_mode: null },
    note: "Quantity + unit noun is a stock item, never a party.",
  },
  {
    id: "v-purchase-per-unit-rate",
    flow: "voucher",
    input: "per kg 50 rupees",
    output: { intent: "clarify_reply", items: [{ name: "cement", qty: 5000, unit: "kg", rate: 50, amount: 250000 }], amount: 250000 },
    note: "When pending entry has qty, multiply qty x per-unit rate.",
  },
  {
    id: "v-sale-gst-part-payment",
    flow: "voucher",
    input: "Sharma Traders ko 2 lakh ka bill 18% gst extra, 1 lakh upi se mila",
    output: { intent: "sale", kind_certain: true, party: "Sharma Traders", amount: 200000, gst_rate: 18, amount_includes_gst: false, received_amount: 100000, payment_mode: "bank" },
  },
  {
    id: "v-sale-hinglish-typo",
    flow: "voucher",
    input: "ramesh ko 10 bag chawal becha 12000 nagad me",
    output: { intent: "sale", kind_certain: true, party: "ramesh", items: [{ name: "chawal", qty: 10, unit: "bag" }], amount: 12000, payment_mode: "cash" },
  },
  {
    id: "v-receipt-vs-sale",
    flow: "voucher",
    input: "Verma ji se 45k gpay aaya kal",
    output: { intent: "receipt", kind_certain: false, party: "Verma ji", amount: 45000, payment_mode: "bank" },
  },
  {
    id: "v-payment-udhaar",
    flow: "voucher",
    input: "Gupta Hardware ko 15 hazar diya cash me",
    output: { intent: "payment", kind_certain: false, party: "Gupta Hardware", amount: 15000, payment_mode: "cash" },
  },
  {
    id: "v-contra-cash-bank",
    flow: "voucher",
    input: "50000 cash HDFC Bank me jama kiya",
    output: { intent: "contra", amount: 50000, from_account: "Cash", to_account: "HDFC Bank" },
  },
  {
    id: "v-credit-note",
    flow: "voucher",
    input: "Sharma Traders ne 5000 ka maal wapas kiya credit note",
    output: { intent: "credit_note", party: "Sharma Traders", amount: 5000 },
  },
  {
    id: "v-debit-note",
    flow: "voucher",
    input: "Patel Distributors ko 8000 ka purchase return debit note",
    output: { intent: "debit_note", party: "Patel Distributors", amount: 8000 },
  },

  // ---------- STOCK ----------
  {
    id: "s-natural-typos",
    flow: "stock",
    input: "bottoles hai per bottlers 12 rupes and i have 2000 bottols",
    output: { action: "edit", name: "Bottles", unit: "bottle", sale_rate: 12, opening_qty: 2000 },
    note: "Clean obvious spelling errors in item name/unit while keeping numbers exact.",
  },
  {
    id: "s-hinglish-pack",
    flow: "stock",
    input: "Cement 1200kg, 30kg per bag, per bag 250 rupaye",
    output: { intent: "add_item", name: "Cement", unit: "kg", pack_unit: "bag", pack_size: 30, rate_per: "pack", sale_price: 250, opening_stock: 1200, opening_unit: "kg" },
  },
  {
    id: "s-hinglish-add",
    flow: "stock",
    input: "mere paas 500 bag cement hai 350 rupaye ka",
    output: { action: "edit", name: "Cement", unit: "bag", sale_rate: 350, opening_qty: 500 },
  },
  {
    id: "s-edit-rate-only",
    flow: "stock",
    input: "ok rate 15 kar do",
    output: { action: "edit", sale_rate: 15 },
    note: "Contains an edit, NOT a pure confirmation.",
  },
  {
    id: "s-topic-switch",
    flow: "stock",
    input: "cash balance kitna hai",
    output: { action: "unrelated" },
    note: "Different topic while draft is open.",
  },
  {
    id: "s-add-request-no-name",
    flow: "stock",
    input: "stock add karna hai mere ko",
    output: { intent: "add_item", name: null },
    note: "Only a request to add stock: mere, mujhe, mujhko, hume, ko are pronouns, never the item name. Leave name null so the bot asks for the item name.",
  },
  {
    id: "s-add-request-please",
    flow: "stock",
    input: "naya item add karna hai please",
    output: { intent: "add_item", name: null },
    note: "No product named yet; name stays null.",
  },

  // ---------- MONEY (INCOME & EXPENSE) ----------
  {
    id: "m-expense-typo-upi",
    flow: "money",
    input: "aaj bijli bill bhara 2400 phonepe se",
    output: { type: "EXPENSE", amount: 2400, category: "Electricity", mode: "UPI", party: null },
  },
  {
    id: "m-expense-casual-chai",
    flow: "money",
    input: "chaye samosa 120 cash me",
    output: { type: "EXPENSE", amount: 120, category: "Food & Tea", mode: "Cash", party: null },
  },
  {
    id: "m-expense-petrol",
    flow: "money",
    input: "petrol bharwaya 500 gpay se",
    output: { type: "EXPENSE", amount: 500, category: "Fuel", mode: "UPI", party: null },
  },
  {
    id: "m-expense-auto",
    flow: "money",
    input: "aaj auto me 80 gaya",
    output: { type: "EXPENSE", amount: 80, category: "Travel", mode: "Cash", party: null },
  },
  {
    id: "m-income-rent",
    flow: "money",
    input: "dukaan ka kiraya mila 12k bank me",
    output: { type: "INCOME", amount: 12000, category: "Rent", mode: "Bank", party: null },
  },
  {
    id: "m-income-commission",
    flow: "money",
    input: "Raju se commission aaya 3500 upi",
    output: { type: "INCOME", amount: 3500, category: "Commission", mode: "UPI", party: "Raju" },
  },
  {
    id: "m-edit-amount",
    flow: "money",
    input: "nahi 60 tha",
    output: { correction: true, amount: 60 },
  },

  // ---------- REPORTS & ADVICE ----------
  {
    id: "r-cash-balance",
    flow: "report",
    input: "aaj ka cash balance batao",
    output: { intent: "report", report_kind: "cash_balance" },
  },
  {
    id: "r-party-ledger",
    flow: "report",
    input: "Sharma Traders ka hisaab dikhao",
    output: { intent: "report", report_kind: "party_ledger", party: "Sharma Traders" },
  },
  {
    id: "r-gst-summary",
    flow: "report",
    input: "is mahine ka gst summary kitna bana",
    output: { intent: "report", report_kind: "gst_summary" },
  },
  {
    id: "r-stock-report",
    flow: "report",
    input: "godown me kitna stock bacha hai",
    output: { intent: "report", report_kind: "stock" },
  },
  {
    id: "r-receivables",
    flow: "report",
    input: "kisse kitna paisa lena baki hai",
    output: { intent: "report", report_kind: "receivables" },
  },

  // ---------- CONFIRMATIONS ----------
  {
    id: "c-yes-hinglish",
    flow: "confirm",
    input: "okay add kar do",
    output: { action: "confirm" },
  },
  {
    id: "c-yes-save",
    flow: "confirm",
    input: "thik hai save kardo",
    output: { action: "confirm" },
  },
  {
    id: "c-yes-done",
    flow: "confirm",
    input: "haan done",
    output: { action: "confirm" },
  },
  {
    id: "c-no-skip",
    flow: "confirm",
    input: "nahi abhi skip kar do",
    output: { action: "cancel" },
  },
  {
    id: "c-no-rehne-do",
    flow: "confirm",
    input: "rehne do mat banao",
    output: { action: "cancel" },
  },

  ...GOLD_ASSISTANT_EXAMPLES,
];

export function getFewShotExamples(flows: FewShotFlow | FewShotFlow[]): FewShotExample[] {
  const list = Array.isArray(flows) ? flows : [flows];
  const set = new Set<FewShotFlow>(list);
  return FEW_SHOT_EXAMPLES.filter((ex) => set.has(ex.flow));
}

export function formatFewShotBlock(flows: FewShotFlow | FewShotFlow[], limit = 14): string {
  const selected = getFewShotExamples(flows).slice(0, limit);
  if (!selected.length) return "";
  const lines = ["FEW-SHOT EXAMPLES (Hinglish / Hindi / English with typos):"];
  for (const ex of selected) {
    lines.push("- Input: " + JSON.stringify(ex.input) + " => " + JSON.stringify(ex.output) + (ex.note ? " (" + ex.note + ")" : ""));
  }
  return lines.join("\n");
}

export function formatWorkspaceContext(ctx?: WorkspaceAiContext): string {
  if (!ctx) return "";
  const parts: string[] = [];

  if (ctx.parties?.length) {
    parts.push("Known parties: " + ctx.parties.slice(0, 50).join(", "));
  }
  if (ctx.stockItems?.length) {
    const formatted = ctx.stockItems.slice(0, 50).map((item) => {
      const unitInfo = item.packUnit && item.packSize ? item.unit + " (" + item.packSize + " " + item.unit + "/" + item.packUnit + ")" : item.unit || "";
      const aliasInfo = item.aliases?.length ? " [aliases: " + item.aliases.slice(0, 4).join(", ") + "]" : "";
      return item.name + (unitInfo ? " [" + unitInfo + "]" : "") + aliasInfo;
    });
    parts.push("Known stock items: " + formatted.join("; "));
  }
  if (ctx.units?.length) {
    parts.push("Known units: " + ctx.units.slice(0, 30).join(", "));
  }
  if (ctx.recentMessages?.length) {
    const hist = ctx.recentMessages
      .slice(-6)
      .map((m) => (m.from === "customer" ? "Customer: " : "Bot: ") + m.text.replace(/\s+/g, " ").slice(0, 140));
    parts.push("Recent conversation:\n" + hist.join("\n"));
  }
  if (ctx.ragSnippets?.length) {
    parts.push(
      "REFERENCE KNOWLEDGE (for Hinglish terminology & intent matching only — NEVER quote numbers from here; all live balances/stock come from SQL):\n" +
        ctx.ragSnippets.slice(0, 5).map((s, i) => (i + 1) + ". " + s).join("\n"),
    );
  }
  return parts.join("\n");
}
