/**
 * Business transaction flow knowledge (Goods vs Money), from the "Maya's Mug Shop" flow:
 * Purchase -> Stock / Inventory -> Sale -> Receive / Receipt -> Payment.
 *
 * Two parallel tracks:
 *  - Physical goods track: only goods bought FOR RESALE live in Stock / Inventory.
 *    A purchase for business use (computer, laptop, office chair, desk, furniture, printer, AC,
 *    shop fittings...) is a Fixed Asset on the Balance Sheet and never goes into Stock.
 *  - Money track: cash / bank moves only when money actually comes in (Receipt, cash/bank sale)
 *    or goes out (Payment, cash/bank purchase).
 *
 * Pure functions only (no DB), so the same rules drive the Claude prompt, the draft questions,
 * the confirmation card, posting and the reports.
 */

export type PurchasePurpose = "resale" | "fixed_asset";

export const GOLDEN_RULE_1 = "Sale se income banti hai, lekin asli cash Receive/Receipt par aata hai.";
export const GOLDEN_RULE_2 = "Purchase se maal (ya fixed asset) aata hai, lekin asli cash Payment par jaata hai.";

/** Accounting knowledge injected into Claude's live understanding prompt (and the Qdrant seed corpus). */
export const TRANSACTION_FLOW_KNOWLEDGE: readonly string[] = [
  "BUSINESS TRANSACTION FLOW (Goods vs Money) - follow this for entries and for accounting questions:",
  "1. PURCHASE has two kinds. (a) FOR RESALE (goods/stock): items bought to sell, e.g. Maya bought 50 mugs @ Rs 100 on credit -> stock +50 mugs (value +Rs 5,000), supplier is owed Rs 5,000 (Accounts Payable). (b) FOR BUSINESS USE (Fixed Assets): items bought to run the shop/office, e.g. office chair, computer, laptop, desk, furniture, printer, AC, shop fittings -> recorded as Fixed Assets (Balance Sheet), NEVER added to Stock/Inventory.",
  "2. STOCK / INVENTORY: only resale goods live here. A resale purchase increases stock (+qty); a sale decreases stock (-qty). A fixed asset purchase never changes stock.",
  "3. SALE: goods leave the shelf (-qty) and revenue is earned. On credit the customer owes the money (Accounts Receivable); on cash/bank the money comes in at once.",
  "4. RECEIVE / RECEIPT (money in): customer pays cash or settles the invoice into bank -> Cash/Bank increases, receivable decreases.",
  "5. PAYMENT (money out): business pays the supplier to settle the bill -> Cash/Bank decreases, payable decreases.",
  "GOLDEN RULE 1: " + GOLDEN_RULE_1 + " A credit sale creates revenue + receivable, NOT cash. Cash/Bank rises only on a cash/bank sale or when a receipt is recorded.",
  "GOLDEN RULE 2: " + GOLDEN_RULE_2 + " A credit purchase adds stock (or a fixed asset) + payable, NOT cash out. Cash/Bank falls only on a cash/bank purchase or when a payment is recorded.",
  "PURCHASE PURPOSE (purchase_purpose field): 'office ke liye 1 computer kharida', 'dukaan ke liye laptop liya', 'shop ke liye AC purchase kiya', 'business use ke liye furniture' -> purchase, purchase_purpose 'fixed_asset'. 'bechne ke liye 50 mugs kharide', 'stock ke liye' -> purchase, purchase_purpose 'resale'. If the bought item is already in the business's known stock items, it is resale unless the user says it is for office/business use.",
  "AMBIGUOUS PURCHASE: if a purchase names an item that could be either (e.g. '10 chair kharida', 'laptop kharida') and the item is NOT in known stock items and no purpose is stated, the app asks in one line: 'Ye bechne ke liye stock hai ya office/business use ke liye fixed asset?'. When bot_is_asking is purchasePurpose, the user's answer ('bechne ke liye', 'stock', 'resale' -> resale; 'office ke liye', 'business use', 'fixed asset', 'khud ke use ke liye' -> fixed_asset) sets purchase_purpose; keep all other draft details.",
  "ANSWERING ACCOUNTING QUESTIONS: answer in short, warm Hinglish using this flow. 'office ke liye chair kharidi to kya wo stock mein aayegi?' -> Nahi, office/business use ki chair Fixed Asset hai, stock (bechne wala maal) mein nahi aati. 'credit sale kiya to mera cash kyun nahi badha?' -> Golden Rule 1: credit sale se income aur customer se lena badhta hai, cash tab badhega jab customer payment karega aur receipt likhi jayegi. 'sale aur receipt mein farq?' -> sale maal bechna/income hai, receipt paisa aana hai. 'purchase aur payment mein farq?' -> purchase maal/asset kharidna hai, payment paisa dena hai (Golden Rule 2).",
];

export const TRANSACTION_FLOW_PROMPT = TRANSACTION_FLOW_KNOWLEDGE.join("\n");

const BUSINESS_USE = /\b(office|ofis|dukaan|dukan|shop|business|apne|khud|personal|official)\s+(ke\s+|k\s+)?(liye|liyea|liyae|leye|use|istemal|kaam)\b|\b(office|business|official|personal)\s+use\b|\bfixed\s*assets?\b|\buse\s+(karne|ke)\s+(ke\s+)?liye\b|\bistemal\s+(karne\s+)?ke\s+liye\b/i;
const OFFICE_PLACE = /\b(office|ofis)\s+(ke\s+|k\s+)?(liye|liyea|liyae|leye|use|istemal|kaam)\b|\boffice\s+use\b|\b(business|official|personal)\s+use\b|\bfixed\s*assets?\b|\b(apne|khud)\s+(ke\s+)?(liye|use)\b|\buse\s+(karne|ke)\s+(ke\s+)?liye\b|\bistemal\s+(karne\s+)?ke\s+liye\b/i;
const SHOP_PLACE = /\b(dukaan|dukan|shop)\s+(ke\s+|k\s+)?(liye|liyea|liyae|leye|use|istemal|kaam)\b/i;
const RESALE = /\bbechne\s+(ke\s+|k\s+)?liye\b|\bbechne\s+ke\s+liyea?\b|\bfor\s+(re)?sale\b|\bresale\b|\bstock\s+(ke\s+|k\s+)?liye\b|\bbechne\s+(ke\s+)?(liye|waste)\b|\bsell\s+karne\s+ke\s+liye\b|\bbechne\s+wala\b|\bfor\s+selling\b/i;

/** Items that may be bought either to resell or for office/business use. */
const AMBIGUOUS_ASSET_WORDS = [
  "chair", "chairs", "kursi", "kursiyan", "table", "tables", "desk", "laptop", "laptops", "computer", "computers", "printer", "printers",
  "ac", "a c", "air conditioner", "furniture", "sofa", "almirah", "almari", "cupboard", "shelf", "rack", "fan", "fridge", "refrigerator",
  "cctv", "camera", "inverter", "ups", "scanner", "monitor", "xerox", "photocopier", "machine", "generator", "tv", "water cooler", "cooler",
  "billing machine", "counter", "showcase", "weighing machine", "safe", "locker", "mobile", "phone", "tablet", "router", "geyser",
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

export function isAmbiguousAssetItem(name: string | null | undefined): boolean {
  const n = norm(name ?? "");
  if (!n) return false;
  return AMBIGUOUS_ASSET_WORDS.some((w) => n === w || n.split(" ").includes(w) || (w.includes(" ") && n.includes(w)));
}

/** Fixed asset ledger for a purchased business-use item. */
export function fixedAssetLedger(itemName: string | null | undefined, raw = ""): string {
  const n = norm((itemName ?? "") + " " + raw);
  if (/\b(laptop|laptops|computer|computers|printer|printers|scanner|monitor|ups|router|tablet|xerox|photocopier|billing machine)\b/.test(n)) return "Computer & Office Equipment";
  if (/\b(chair|chairs|kursi|table|tables|desk|furniture|sofa|almirah|almari|cupboard|shelf|rack|counter|showcase)\b/.test(n)) return "Furniture & Fixtures";
  return "Fixed Assets";
}

export const FIXED_ASSET_LEDGERS = ["Fixed Assets", "Computer & Office Equipment", "Furniture & Fixtures"] as const;

/** True when a saved purchase voucher is a fixed asset (business use) purchase. */
export function isFixedAssetLedger(accountLedger: string | null | undefined): boolean {
  const a = (accountLedger ?? "").trim().toLowerCase();
  return (FIXED_ASSET_LEDGERS as readonly string[]).some((l) => l.toLowerCase() === a);
}

/**
 * Purpose stated in the user's own words. "office ke liye" is always business use; "dukaan/shop ke liye"
 * is business use only for asset-like items ("shop ke liye AC"), not for goods ("dukaan ke liye 50 mugs").
 */
export function purposeFromWords(text: string, itemName?: string | null): PurchasePurpose | null {
  const t = text || "";
  if (RESALE.test(t)) return "resale";
  if (OFFICE_PLACE.test(t)) return "fixed_asset";
  if (SHOP_PLACE.test(t) && (isAmbiguousAssetItem(itemName) || AMBIGUOUS_ASSET_WORDS.some((w) => norm(t).split(" ").includes(w)))) return "fixed_asset";
  if (BUSINESS_USE.test(t) && !SHOP_PLACE.test(t)) return "fixed_asset";
  return null;
}

/** Short answer to the resale-vs-fixed-asset question: "stock", "bechne ke liye", "office", "fixed asset". */
export function readPurposeAnswer(text: string): PurchasePurpose | null {
  const t = norm(text);
  if (!t || t.split(" ").length > 7) return null;
  if (/\b(stock|resale|bechne|bechna|sale ke liye|selling|sell)\b/.test(t)) return "resale";
  if (/\b(fixed asset|fixed assets|asset|office|business|use|istemal|khud|apne|dukaan|shop)\b/.test(t)) return "fixed_asset";
  return null;
}

export type PurposeInput = {
  kind: string;
  itemName?: string | null;
  /** Purpose already on the draft. */
  current?: PurchasePurpose | "" | null;
  /** Purpose Claude returned for this message. */
  fromModel?: PurchasePurpose | null;
  /** The user's message. */
  text: string;
  /** Names (and aliases) of the customer's existing stock items. */
  knownItems: string[];
  /** True when the bot just asked the resale-vs-fixed-asset question. */
  answering?: boolean;
};

function inStock(itemName: string | null | undefined, known: string[]): boolean {
  const n = norm(itemName ?? "").replace(/s$/, "");
  if (!n) return false;
  return known.some((k) => {
    const kk = norm(k).replace(/s$/, "");
    return kk === n || kk.includes(n) || n.includes(kk);
  });
}

/**
 * Decides the purchase purpose for a draft.
 *  - An answer to the purpose question wins, then words in the message, then Claude's purpose.
 *  - A purpose already on the draft stays unless the user changes it.
 *  - Item already in stock -> resale (unless business use was stated).
 *  - Asset-like item not in stock and nothing said -> "" (unknown: ask).
 *  - Anything else -> resale.
 * Returns undefined for non-purchase drafts.
 */
export function resolvePurchasePurpose(input: PurposeInput): PurchasePurpose | "" | undefined {
  if (input.kind !== "purchase") return undefined;
  if (input.answering) {
    const answer = readPurposeAnswer(input.text);
    if (answer) return answer;
  }
  const words = purposeFromWords(input.text, input.itemName);
  if (words) return words;
  if (input.fromModel) return input.fromModel;
  if (input.current) return input.current;
  if (inStock(input.itemName, input.knownItems)) return "resale";
  if (isAmbiguousAssetItem(input.itemName)) return "";
  return "resale";
}

const rupees = (n: number) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

type FlowDraft = {
  kind: string;
  mode: string;
  party: string;
  purchasePurpose?: PurchasePurpose | "";
  items?: { name: string; qty: number | null; unit: string }[];
};

/**
 * One or two short lines for the confirmation card: what happens to goods / assets and to money.
 */
export function flowImpactLines(draft: FlowDraft, total: number): string[] {
  const mode = draft.mode;
  const money = mode === "Bank" ? "Bank" : "Cash";
  const party = draft.party && !/^cash/i.test(draft.party) ? draft.party : "";
  const line = draft.items?.length === 1 ? draft.items[0]! : null;
  const qtyText = line?.qty ? line.qty.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + " " + (line.unit || "") + " " + line.name : line?.name ?? "";
  if (draft.kind === "purchase") {
    const goods = draft.purchasePurpose === "fixed_asset"
      ? "🏢 Fixed Asset (Business Use, not resale stock)" + (line ? ": " + (line.name || "") : "") + " — Stock/Inventory mein nahi jayega"
      : "📦 Stock (bechne ke liye maal)" + (qtyText && line?.qty ? ": +" + qtyText.trim() : "") ;
    const cash = mode === "Credit"
      ? "💰 Udhaar: " + (party || "supplier") + " ko dena (Payable) " + rupees(total) + " badhega; Cash/Bank abhi nahi jayega (payment karne par jayega)"
      : "💰 " + money + " se " + rupees(total) + " jayega";
    return [goods, cash];
  }
  if (draft.kind === "sale") {
    const goods = "📦 Stock" + (qtyText && line?.qty ? ": −" + qtyText.trim() : " se maal jayega");
    const cash = mode === "Credit"
      ? "💰 Udhaar: " + (party || "customer") + " se lena (Receivable) " + rupees(total) + " badhega; Cash/Bank abhi nahi badhega (receipt par badhega)"
      : "💰 " + money + " mein " + rupees(total) + " aayega";
    return [goods, cash];
  }
  if (draft.kind === "receipt") {
    return ["💰 " + money + " +" + rupees(total) + "; " + (party || "customer") + " se lena (Receivable) kam hoga"];
  }
  if (draft.kind === "payment") {
    return ["💰 " + money + " −" + rupees(total) + "; " + (party || "supplier") + " ko dena (Payable) kam hoga"];
  }
  return [];
}

export const PURPOSE_QUESTION = "Ye bechne ke liye stock hai ya office/business use ke liye fixed asset?";
