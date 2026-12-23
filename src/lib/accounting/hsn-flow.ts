import { gstRateForHsn, normalizeHsn, suggestHsnForProduct, type HsnSuggestion } from "./hsn";

/** Exact question the user asked us to show whenever an HSN code is needed. */
export const HSN_ASK = "What is the HSN code for this product?";

export type HsnPhase = "" | "ask" | "options" | "category" | "confirm";

export type HsnFields = {
  hsn: string;
  hsnConfirmed: boolean;
  hsnSkipped: boolean;
  hsnSuggested: string;
  hsnPhase: HsnPhase;
  gstRate: number | null;
  category: string;
};

export type HsnTurn =
  | { kind: "confirm"; hsn: string; gstRate: number | null }
  | { kind: "unknown" }
  | { kind: "manual" }
  | { kind: "category_ask" }
  | { kind: "suggest"; suggestion: HsnSuggestion; category: string }
  | { kind: "skip" }
  | { kind: "reject" }
  | { kind: "need_code" }
  | { kind: "need_category" }
  | { kind: "need_approval" };

export const HSN_BUTTONS = [
  { id: "hsn_manual", title: "HSN likhein" },
  { id: "hsn_category", title: "Category bataun" },
  { id: "hsn_skip", title: "Skip for now" },
] as const;

export function emptyHsnFields(): HsnFields {
  return { hsn: "", hsnConfirmed: false, hsnSkipped: false, hsnSuggested: "", hsnPhase: "", gstRate: null, category: "" };
}

export function hsnSettled(fields: Pick<HsnFields, "hsn" | "hsnConfirmed" | "hsnSkipped">): boolean {
  return Boolean(fields.hsnSkipped || (fields.hsnConfirmed && normalizeHsn(fields.hsn)));
}

export function hsnAskText(productName?: string): string {
  const who = productName?.trim() ? " (" + productName.trim() + ")" : "";
  return [
    HSN_ASK.replace("this product", "this product" + who),
    "",
    "Agar pata nahi hai, to *pata nahi* likhiye. Tab ye options milenge:",
    "• Enter HSN code manually",
    "• Share the product category/type to get an HSN suggestion",
    "• Skip for now",
  ].join("\n");
}

export function hsnUnknownText(): string {
  return [
    "Koi baat nahi. Aap ye kar sakte hain:",
    "• *Enter HSN code manually*",
    "• *Share the product category/type* — main HSN suggest karunga, aap approve karoge tabhi use hoga",
    "• *Skip for now* — GST aur invoice tab tak final nahi honge",
  ].join("\n");
}

export function hsnCategoryText(): string {
  return "Product ki category ya type kya hai? Jaise: cement, laptop, bakery, chair.";
}

export function hsnConfirmText(suggestion: HsnSuggestion): string {
  return [
    "Is type ke liye HSN *" + suggestion.hsn + "* (" + suggestion.description + ") suggest hai.",
    "Ye abhi confirm nahi hai. Approve karne ke liye *haan* likhiye, ya sahi HSN code khud likh dijiye.",
    "GST calculation aur invoice tabhi final honge jab aap HSN approve karenge.",
  ].join("\n");
}

export function hsnSkipText(): string {
  return "Theek hai, HSN abhi skip. GST calculation aur tax invoice tab tak final nahi honge jab tak HSN confirm na ho.";
}

const UNKNOWN = /^(pata nahi|pata nahin|nahi pata|nahin pata|malum nahi|maloom nahi|i don'?t know|dont know|don't know|idk|unknown|not sure)[\s!.]*$/i;
const SKIP = /^(skip|skip for now|abhi skip|baad mein|baad me|rehne do|chhod do|chhodo)[\s!.]*$/i;
const MANUAL = /^(hsn_manual|enter hsn( code)?( manually)?|hsn likhein|manually|khud likh(ein|unga|ungi)?)[\s!.]*$/i;
const CATEGORY_BTN = /^(hsn_category|category bataun|share (the )?product category(\/type)?|category|type)[\s!.]*$/i;
const YES = /^(haan|han|ha|yes|y|ok|okay|approve|confirm|theek|thik|sahi)[\s!.]*$/i;
const NO = /^(nahi|nahin|nhi|no|reject|galat)[\s!.]*$/i;

export function readHsnCode(text: string): string {
  const labelled = text.match(/\b(?:hsn|sac)\s*(?:code|no|number)?\s*[:=]?\s*(\d{4,8})\b/i);
  if (labelled?.[1]) return normalizeHsn(labelled[1]);
  const bare = text.trim().match(/^(\d{4,8})$/);
  return bare?.[1] ? normalizeHsn(bare[1]) : "";
}

export function applyConfirmedHsn(fields: HsnFields, hsn: string, gstRate?: number | null): HsnFields {
  const code = normalizeHsn(hsn);
  const derived = gstRateForHsn(code);
  return {
    ...fields,
    hsn: code,
    hsnConfirmed: Boolean(code),
    hsnSkipped: false,
    hsnSuggested: "",
    hsnPhase: "",
    gstRate: gstRate ?? fields.gstRate ?? derived,
  };
}

/** Reads one reply while the bot is waiting for HSN, a category, or suggestion approval. */
export function readHsnTurn(body: string, fields: HsnFields): HsnTurn | null {
  const text = body.trim();
  if (!text) return null;
  const phase = fields.hsnPhase || (hsnSettled(fields) ? "" : "ask");
  const typed = readHsnCode(text);

  if (typed && (phase === "ask" || phase === "options" || phase === "confirm" || phase === "category" || phase === "")) {
    return { kind: "confirm", hsn: typed, gstRate: gstRateForHsn(typed) };
  }

  if (phase === "confirm") {
    if (YES.test(text) && fields.hsnSuggested) {
      const suggestion = suggestionFromCode(fields.hsnSuggested, fields.category);
      if (suggestion) return { kind: "confirm", hsn: suggestion.hsn, gstRate: suggestion.gstRate };
    }
    if (NO.test(text) || UNKNOWN.test(text)) return { kind: "reject" };
    if (SKIP.test(text) || text === "hsn_skip") return { kind: "skip" };
    return { kind: "need_approval" };
  }

  if (phase === "category") {
    if (SKIP.test(text) || text === "hsn_skip") return { kind: "skip" };
    if (MANUAL.test(text)) return { kind: "manual" };
    const category = text.replace(/^(category|type|product)\s*[:=-]?\s*/i, "").trim();
    if (category.length < 2) return { kind: "need_category" };
    const suggestion = suggestHsnForProduct(category, undefined, category);
    if (!suggestion) return { kind: "need_category" };
    return { kind: "suggest", suggestion, category };
  }

  if (phase === "options") {
    if (MANUAL.test(text) || text === "hsn_manual") return { kind: "manual" };
    if (CATEGORY_BTN.test(text) || text === "hsn_category") return { kind: "category_ask" };
    if (SKIP.test(text) || text === "hsn_skip") return { kind: "skip" };
    if (UNKNOWN.test(text)) return { kind: "unknown" };
    const suggestion = suggestHsnForProduct(text, undefined, text);
    if (suggestion && !/\d/.test(text)) return { kind: "suggest", suggestion, category: text };
    return { kind: "need_code" };
  }

  if (UNKNOWN.test(text)) return { kind: "unknown" };
  if (SKIP.test(text) || text === "hsn_skip") return { kind: "skip" };
  if (MANUAL.test(text) || text === "hsn_manual") return { kind: "manual" };
  if (CATEGORY_BTN.test(text) || text === "hsn_category") return { kind: "category_ask" };
  if (phase === "ask" || phase === "") return typed ? { kind: "confirm", hsn: typed, gstRate: gstRateForHsn(typed) } : { kind: "need_code" };
  return null;
}

export function applyHsnTurn(fields: HsnFields, turn: HsnTurn): HsnFields {
  switch (turn.kind) {
    case "confirm":
      return applyConfirmedHsn(fields, turn.hsn, turn.gstRate ?? fields.gstRate);
    case "unknown":
      return { ...fields, hsnPhase: "options", hsnConfirmed: false, hsnSkipped: false };
    case "manual":
      return { ...fields, hsnPhase: "ask" };
    case "category_ask":
      return { ...fields, hsnPhase: "category" };
    case "suggest":
      return { ...fields, hsnPhase: "confirm", hsnSuggested: turn.suggestion.hsn, category: turn.category, hsnConfirmed: false, hsn: "" };
    case "skip":
      return { ...fields, hsn: "", hsnConfirmed: false, hsnSkipped: true, hsnSuggested: "", hsnPhase: "", gstRate: 0 };
    case "reject":
      return { ...fields, hsnPhase: "options", hsnSuggested: "", hsn: "", hsnConfirmed: false };
    case "need_code":
    case "need_category":
    case "need_approval":
      return fields;
    default: {
      const exhaustive: never = turn;
      return exhaustive;
    }
  }
}

export function hsnTurnReply(turn: HsnTurn, productName?: string): string {
  switch (turn.kind) {
    case "confirm":
      return "HSN *" + turn.hsn + "* confirm ho gaya." + (turn.gstRate !== null ? " Is HSN par GST " + turn.gstRate + "% lagta hai." : "");
    case "unknown":
      return hsnUnknownText();
    case "manual":
      return hsnAskText(productName);
    case "category_ask":
      return hsnCategoryText();
    case "suggest":
      return hsnConfirmText(turn.suggestion);
    case "skip":
      return hsnSkipText();
    case "reject":
      return "Theek hai, suggestion use nahi kiya.\n\n" + hsnUnknownText();
    case "need_code":
      return hsnAskText(productName);
    case "need_category":
      return "Is type se HSN suggest nahi ho paya. Category thodi saaf likhiye, jaise: *cement* ya *laptop*.\n\n" + hsnCategoryText();
    case "need_approval":
      return "Suggestion tabhi use hoga jab aap *haan* likhenge, ya sahi HSN code bhejenge.";
    default: {
      const exhaustive: never = turn;
      return exhaustive;
    }
  }
}

export function nextHsnQuestion(fields: HsnFields, productName?: string): { field: "hsn" | "hsnUnknown" | "hsnCategory" | "hsnConfirm"; text: string } | null {
  if (hsnSettled(fields)) return null;
  if (fields.hsnPhase === "options") return { field: "hsnUnknown", text: hsnUnknownText() };
  if (fields.hsnPhase === "category") return { field: "hsnCategory", text: hsnCategoryText() };
  if (fields.hsnPhase === "confirm" && fields.hsnSuggested) {
    const suggestion = suggestionFromCode(fields.hsnSuggested, fields.category);
    return { field: "hsnConfirm", text: suggestion ? hsnConfirmText(suggestion) : hsnAskText(productName) };
  }
  return { field: "hsn", text: hsnAskText(productName) };
}

function suggestionFromCode(hsn: string, category: string): HsnSuggestion | null {
  const fromCategory = category ? suggestHsnForProduct(category, undefined, category) : null;
  if (fromCategory && fromCategory.hsn === hsn) return fromCategory;
  const gstRate = gstRateForHsn(hsn);
  if (!hsn || gstRate === null) return fromCategory;
  return { hsn, gstRate, description: fromCategory?.description || "suggested HSN" };
}

export function billNeedsHsn(kind: string): boolean {
  return kind === "sale" || kind === "purchase" || kind === "credit_note" || kind === "debit_note";
}

export function specHsnFields(spec: { hsn: string; gstRate: number | null; category: string; hsnConfirmed?: boolean; hsnSkipped?: boolean; hsnSuggested?: string; hsnPhase?: HsnPhase }): HsnFields {
  return {
    hsn: spec.hsn || "",
    hsnConfirmed: Boolean(spec.hsnConfirmed) || Boolean(normalizeHsn(spec.hsn) && !spec.hsnSuggested),
    hsnSkipped: Boolean(spec.hsnSkipped),
    hsnSuggested: spec.hsnSuggested || "",
    hsnPhase: spec.hsnPhase || "",
    gstRate: spec.gstRate,
    category: spec.category || "",
  };
}

export function applySpecHsnReply<T extends { hsn: string; gstRate: number | null; category: string; hsnConfirmed?: boolean; hsnSkipped?: boolean; hsnSuggested?: string; hsnPhase?: HsnPhase; name?: string }>(
  spec: T,
  body: string,
): { spec: T; reply: string; buttons: boolean } | null {
  const fields = specHsnFields(spec);
  if (hsnSettled(fields) && !spec.hsnPhase) return null;
  const turn = readHsnTurn(body, { ...fields, hsnPhase: fields.hsnPhase || "ask" });
  if (!turn) return null;
  const next = applyHsnTurn({ ...fields, hsnPhase: fields.hsnPhase || "ask" }, turn);
  return {
    spec: { ...spec, hsn: next.hsn, gstRate: next.hsnSkipped ? spec.gstRate : (next.gstRate ?? spec.gstRate), category: next.category || spec.category, hsnConfirmed: next.hsnConfirmed, hsnSkipped: next.hsnSkipped, hsnSuggested: next.hsnSuggested, hsnPhase: next.hsnPhase },
    reply: hsnTurnReply(turn, spec.name),
    buttons: next.hsnPhase === "options",
  };
}
