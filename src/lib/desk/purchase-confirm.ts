import { validatePartyGstin } from "@/lib/accounting/states";
import { inr, totals, type EntryDraft } from "@/lib/desk/nlu";
import { readModeAnswer } from "@/lib/desk/voucher-merge";

export type PurchaseStage = "" | "summary" | "stock" | "payment" | "gstin" | "edit" | "qty" | "mode" | "gstinEnter" | "ready";

export type PurchaseConfirmState = {
  summary: boolean;
  stock: "" | "yes" | "no";
  payment: "" | "yes" | "skip";
  gstin: "" | "entered" | "skip" | "none";
  stage: PurchaseStage;
};

export type PurchaseButton = { id: string; title: string };

export type PurchaseTurn =
  | { handled: false }
  | { handled: true; cancel: true }
  | { handled: true; save: true; draft: EntryDraft }
  | { handled: true; draft: EntryDraft; text: string; buttons: PurchaseButton[] };

const TITLE_ACTION: Record<string, string> = {
  "confirm purchase": "confirm_purchase",
  "edit purchase": "edit_purchase",
  cancel: "cancel",
  "confirm stock update": "confirm_stock",
  "edit quantity": "edit_qty",
  "do not update stock": "skip_stock",
  "confirm payment": "confirm_pay",
  "change payment mode": "change_pay",
  "skip payment entry": "skip_pay",
  "enter gstin": "enter_gstin",
  "skip gstin": "skip_gstin",
  "no gst bill": "no_gst_bill",
};

export function emptyPurchaseConfirm(): PurchaseConfirmState {
  return { summary: false, stock: "", payment: "", gstin: "", stage: "" };
}

export function readPurchaseConfirm(draft: EntryDraft): PurchaseConfirmState {
  const saved = draft.purchaseConfirm;
  if (!saved) return emptyPurchaseConfirm();
  return {
    summary: Boolean(saved.summary),
    stock: saved.stock === "yes" || saved.stock === "no" ? saved.stock : "",
    payment: saved.payment === "yes" || saved.payment === "skip" ? saved.payment : "",
    gstin: saved.gstin === "entered" || saved.gstin === "skip" || saved.gstin === "none" ? saved.gstin : "",
    stage: saved.stage,
  };
}

export function resetPurchaseConfirm(draft: EntryDraft): EntryDraft {
  return { ...draft, purchaseConfirm: emptyPurchaseConfirm(), skipStockUpdate: false, skipPaymentEntry: false };
}

export function gstinRequired(draft: EntryDraft): boolean {
  if (draft.kind !== "purchase") return false;
  if (draft.hsnSkipped) return false;
  if ((draft.gstRate ?? 0) <= 0) return false;
  if (draft.gstin && draft.gstin !== "UNREGISTERED") return false;
  const state = readPurchaseConfirm(draft);
  return !state.gstin;
}

export function needsStockStep(draft: EntryDraft): boolean {
  return draft.kind === "purchase" && draft.purchasePurpose !== "fixed_asset" && Boolean(draft.items?.[0]?.name);
}

export function purchaseReadyToSave(draft: EntryDraft): boolean {
  if (draft.kind !== "purchase") return true;
  const state = readPurchaseConfirm(draft);
  if (!state.summary) return false;
  if (needsStockStep(draft) && !state.stock) return false;
  if (!state.payment) return false;
  if (gstinRequired(draft)) return false;
  return true;
}

export function nextPurchaseStage(draft: EntryDraft): PurchaseStage {
  const state = readPurchaseConfirm(draft);
  if (!state.summary) return "summary";
  if (needsStockStep(draft) && !state.stock) return "stock";
  if (!state.payment) return "payment";
  if (gstinRequired(draft)) return "gstin";
  return "ready";
}

export function inPurchaseConfirmFlow(draft: EntryDraft): boolean {
  if (draft.kind !== "purchase") return false;
  const asking = draft.asking || "";
  return asking.startsWith("purchase") || Boolean(readPurchaseConfirm(draft).stage);
}

function itemLine(draft: EntryDraft): string {
  const item = draft.items?.[0];
  if (!item) return "";
  const qty = item.qty ? item.qty.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + (item.unit ? " " + item.unit : "") : "";
  const rate = item.rate ? inr(item.rate) + (item.unit ? "/" + item.unit : "") : "";
  return [item.name, qty, rate ? "× " + rate : ""].filter(Boolean).join(" ");
}

function displayDate(iso: string): string {
  const [y, m, d] = (iso || "").split("-");
  return d && m && y ? d + "-" + m + "-" + y : iso;
}

export function purchaseSummaryText(draft: EntryDraft): string {
  const t = totals(draft);
  const gstReady = !draft.hsnSkipped && (Boolean(draft.hsnConfirmed) || Boolean(draft.hsn));
  const lines = [
    "🧾 *Purchase — check karein*",
    "",
    "Type: Purchase",
    "Party: " + (draft.party || "—"),
  ];
  const item = itemLine(draft);
  if (item) lines.push("Item: " + item);
  lines.push("Date: " + displayDate(draft.date));
  if (gstReady && (draft.gstRate ?? 0) > 0) {
    lines.push("Taxable: " + inr(t.taxable));
    lines.push("GST " + draft.gstRate + "%: " + inr(t.gst));
    lines.push("*Total: " + inr(t.total) + "*");
  } else {
    lines.push("*Amount: " + inr(t.total) + "*");
    if (draft.hsnSkipped) lines.push("GST: HSN confirm hone ke baad final hoga");
  }
  lines.push("Payment: " + (draft.mode || "Credit"));
  return lines.join("\n");
}

export function purchaseStockText(draft: EntryDraft): string {
  const item = draft.items?.[0];
  const qty = item?.qty ? item.qty.toLocaleString("en-IN", { maximumFractionDigits: 3 }) : "";
  const unit = item?.unit || "pcs";
  const name = item?.name || "item";
  if (draft.purchasePurpose === "fixed_asset") {
    return [
      "📦 *Stock update*",
      "",
      "Item: " + name,
      "Fixed asset / office use — sale wale stock me nahi jayega.",
    ].join("\n");
  }
  return [
    "📦 *Stock update*",
    "",
    "Item: " + name,
    "Qty: +" + (qty || "—") + " " + unit,
    "Ye maal sale ke liye stock me add hoga.",
  ].join("\n");
}

export function purchasePaymentText(draft: EntryDraft): string {
  const t = totals(draft);
  const mode = draft.skipPaymentEntry ? "Credit" : draft.mode || "Credit";
  if (mode === "Credit") {
    return [
      "💳 *Payment / bank*",
      "",
      "Amount: " + inr(t.total),
      "Mode: Credit (udhaar)",
      "Abhi Cash/Bank se payment nahi jayegi.",
    ].join("\n");
  }
  const from = mode === "Bank" ? "Bank" : "Cash";
  return [
    "💳 *Payment / bank*",
    "",
    "Amount: " + inr(t.total),
    "Mode: " + mode,
    "Payment " + from + " se jayegi.",
  ].join("\n");
}

export function purchaseGstinText(): string {
  return [
    "🧾 *GSTIN / ITC*",
    "",
    "Supplier ka GSTIN hai is purchase par?",
    "ITC ke liye bill par GSTIN hona chahiye.",
  ].join("\n");
}

export function purchaseStageButtons(stage: PurchaseStage, intakeId: string): PurchaseButton[] {
  switch (stage) {
    case "summary":
      return [
        { id: "confirm_purchase:" + intakeId, title: "Confirm Purchase" },
        { id: "edit_purchase:" + intakeId, title: "Edit Purchase" },
        { id: "cancel_draft:" + intakeId, title: "Cancel" },
      ];
    case "stock":
      return [
        { id: "confirm_stock:" + intakeId, title: "Confirm Stock Update" },
        { id: "edit_qty:" + intakeId, title: "Edit Quantity" },
        { id: "skip_stock:" + intakeId, title: "Do Not Update Stock" },
      ];
    case "payment":
      return [
        { id: "confirm_pay:" + intakeId, title: "Confirm Payment" },
        { id: "change_pay:" + intakeId, title: "Change Payment Mode" },
        { id: "skip_pay:" + intakeId, title: "Skip Payment Entry" },
      ];
    case "gstin":
      return [
        { id: "enter_gstin:" + intakeId, title: "Enter GSTIN" },
        { id: "skip_gstin:" + intakeId, title: "Skip GSTIN" },
        { id: "no_gst_bill:" + intakeId, title: "No GST Bill" },
      ];
    case "edit":
    case "qty":
    case "mode":
    case "gstinEnter":
    case "ready":
    case "":
      return [];
    default: {
      const exhaustive: never = stage;
      return exhaustive;
    }
  }
}

export function purchaseStageText(draft: EntryDraft, stage: PurchaseStage): string {
  switch (stage) {
    case "summary":
      return purchaseSummaryText(draft);
    case "stock":
      return purchaseStockText(draft);
    case "payment":
      return purchasePaymentText(draft);
    case "gstin":
      return purchaseGstinText();
    case "edit":
      return ["✏️ *Purchase edit*", "", "Kya badalna hai likhiye:", "• party · item · qty · rate · date · GST"].join("\n");
    case "qty":
      return ["📦 *Quantity*", "", "Nayi quantity likhiye, jaise: *400 pcs*"].join("\n");
    case "mode":
      return ["💳 *Payment mode*", "", "Cash · Bank (UPI/NEFT) · Credit (udhaar)?"].join("\n");
    case "gstinEnter":
      return ["🧾 *GSTIN*", "", "Supplier ka 15-character GSTIN likhiye."].join("\n");
    case "ready":
    case "":
      return "";
    default: {
      const exhaustive: never = stage;
      return exhaustive;
    }
  }
}

export function askingForStage(stage: PurchaseStage): EntryDraft["asking"] {
  switch (stage) {
    case "summary":
      return "purchaseSummary";
    case "stock":
      return "purchaseStock";
    case "payment":
      return "purchasePayment";
    case "gstin":
      return "purchaseGstin";
    case "edit":
      return "purchaseEdit";
    case "qty":
      return "purchaseQty";
    case "mode":
      return "purchaseMode";
    case "gstinEnter":
      return "purchaseGstinEnter";
    case "ready":
    case "":
      return "";
    default: {
      const exhaustive: never = stage;
      return exhaustive;
    }
  }
}

export function preparePurchaseConfirm(draft: EntryDraft, intakeId: string): { draft: EntryDraft; text: string; buttons: PurchaseButton[] } {
  const stage = nextPurchaseStage(draft);
  const next: EntryDraft = {
    ...draft,
    purchaseConfirm: { ...readPurchaseConfirm(draft), stage },
    asking: askingForStage(stage),
  };
  return { draft: next, text: purchaseStageText(next, stage), buttons: purchaseStageButtons(stage, intakeId) };
}

function currentStage(draft: EntryDraft): PurchaseStage {
  const asking = draft.asking || "";
  if (asking === "purchaseSummary") return "summary";
  if (asking === "purchaseStock") return "stock";
  if (asking === "purchasePayment") return "payment";
  if (asking === "purchaseGstin") return "gstin";
  if (asking === "purchaseEdit") return "edit";
  if (asking === "purchaseQty") return "qty";
  if (asking === "purchaseMode") return "mode";
  if (asking === "purchaseGstinEnter") return "gstinEnter";
  return readPurchaseConfirm(draft).stage || nextPurchaseStage(draft);
}

function readAction(body: string): string {
  const raw = body.trim();
  const btn = /^(confirm_purchase|edit_purchase|confirm_stock|edit_qty|skip_stock|confirm_pay|change_pay|skip_pay|enter_gstin|skip_gstin|no_gst_bill|cancel_draft|confirm_draft):/.exec(raw);
  if (btn?.[1]) return btn[1] === "confirm_draft" ? "yes" : btn[1] === "cancel_draft" ? "cancel" : btn[1];
  const title = TITLE_ACTION[raw.toLowerCase()];
  if (title) return title;
  if (/^(haan|han|ha|yes|y|ok|okay|confirm)[\s!.]*$/i.test(raw)) return "yes";
  if (/^(cancel|ruko|stop)[\s!.]*$/i.test(raw)) return "cancel";
  return "";
}

function withStage(draft: EntryDraft, patch: Partial<PurchaseConfirmState>, stage: PurchaseStage): EntryDraft {
  return {
    ...draft,
    purchaseConfirm: { ...readPurchaseConfirm(draft), ...patch, stage },
    asking: askingForStage(stage),
  };
}

function afterConfirm(draft: EntryDraft, intakeId: string): PurchaseTurn {
  if (purchaseReadyToSave(draft) || nextPurchaseStage(draft) === "ready") {
    const ready = withStage(draft, { stage: "ready" }, "ready");
    return { handled: true, save: true, draft: ready };
  }
  const prepared = preparePurchaseConfirm(draft, intakeId);
  return { handled: true, draft: prepared.draft, text: prepared.text, buttons: prepared.buttons };
}

function showStage(draft: EntryDraft, stage: PurchaseStage, intakeId: string, preface = ""): PurchaseTurn {
  const next = withStage(draft, { stage }, stage);
  const text = (preface ? preface + "\n\n" : "") + purchaseStageText(next, stage);
  return { handled: true, draft: next, text, buttons: purchaseStageButtons(stage, intakeId) };
}

function readQty(body: string): number | null {
  const match = body.trim().match(/(\d+(?:\.\d+)?)/);
  if (!match?.[1]) return null;
  const qty = Number(match[1]);
  return Number.isFinite(qty) && qty > 0 ? qty : null;
}

/** Applies one purchase-confirm reply. Returns handled:false when the message is not for this flow. */
export function applyPurchaseConfirmTurn(draft: EntryDraft, body: string, intakeId: string): PurchaseTurn {
  if (draft.kind !== "purchase") return { handled: false };
  if (!inPurchaseConfirmFlow(draft) && !readAction(body)) return { handled: false };
  if (!inPurchaseConfirmFlow(draft)) return { handled: false };

  const stage = currentStage(draft);
  const action = readAction(body);

  if (action === "cancel") return { handled: true, cancel: true };

  if (stage === "edit") {
    if (action === "edit_purchase") return showStage(draft, "edit", intakeId);
    return { handled: false };
  }

  if (stage === "qty") {
    const qty = readQty(body);
    if (qty === null) return showStage(draft, "qty", intakeId, "Quantity number mein likhiye, jaise: 400.");
    const item = draft.items?.[0];
    if (!item) return showStage(draft, "stock", intakeId);
    const unitMatch = body.trim().match(/\d+(?:\.\d+)?\s*([A-Za-z]+)/);
    const unit = unitMatch?.[1] || item.unit;
    const rate = item.rate;
    const amount = rate ? Math.round(qty * rate * 100) / 100 : draft.amount;
    const next: EntryDraft = {
      ...draft,
      amount,
      items: [{ ...item, qty, unit, amount }],
      purchaseConfirm: { ...readPurchaseConfirm(draft), stock: "", stage: "stock" },
    };
    return showStage(next, "stock", intakeId, "Quantity badal di.");
  }

  if (stage === "mode") {
    const said = readModeAnswer(body);
    if (!said.mode) return showStage(draft, "mode", intakeId, "Cash, Bank, ya Credit likhiye.");
    const mode = said.mode === "cash" ? "Cash" : said.mode === "bank" ? "Bank" : "Credit";
    const next: EntryDraft = {
      ...draft,
      mode,
      skipPaymentEntry: false,
      purchaseConfirm: { ...readPurchaseConfirm(draft), payment: "", stage: "payment" },
    };
    return showStage(next, "payment", intakeId, "Payment mode badal diya.");
  }

  if (stage === "gstinEnter") {
    const gstin = body.trim().toUpperCase().replace(/\s+/g, "");
    const check = validatePartyGstin(gstin);
    if (!check.ok) return showStage(draft, "gstinEnter", intakeId, check.error || "GSTIN sahi format mein likhiye.");
    const next = withStage({ ...draft, gstin }, { gstin: "entered" }, "gstin");
    return afterConfirm(next, intakeId);
  }

  if (stage === "summary") {
    if (action === "edit_purchase") return showStage(draft, "edit", intakeId);
    if (action === "confirm_purchase" || action === "yes") {
      return afterConfirm(withStage(draft, { summary: true }, "summary"), intakeId);
    }
    return showStage(draft, "summary", intakeId, "Pehle Confirm Purchase dabaiye, ya Edit / Cancel.");
  }

  if (stage === "stock") {
    if (action === "edit_qty") return showStage(draft, "qty", intakeId);
    if (action === "confirm_stock" || action === "yes") {
      return afterConfirm({ ...withStage(draft, { stock: "yes" }, "stock"), skipStockUpdate: false }, intakeId);
    }
    if (action === "skip_stock") {
      return afterConfirm({ ...withStage(draft, { stock: "no" }, "stock"), skipStockUpdate: true }, intakeId);
    }
    return showStage(draft, "stock", intakeId, "Stock update confirm kijiye, quantity badaliye, ya stock mat badhaiye.");
  }

  if (stage === "payment") {
    if (action === "change_pay") return showStage(draft, "mode", intakeId);
    if (action === "confirm_pay" || action === "yes") {
      return afterConfirm({ ...withStage(draft, { payment: "yes" }, "payment"), skipPaymentEntry: false }, intakeId);
    }
    if (action === "skip_pay") {
      return afterConfirm({ ...withStage({ ...draft, mode: "Credit" }, { payment: "skip" }, "payment"), skipPaymentEntry: true }, intakeId);
    }
    return showStage(draft, "payment", intakeId, "Payment confirm kijiye, mode badaliye, ya payment entry skip kijiye.");
  }

  if (stage === "gstin") {
    if (action === "enter_gstin") return showStage(draft, "gstinEnter", intakeId);
    if (action === "skip_gstin") {
      return afterConfirm(withStage(draft, { gstin: "skip" }, "gstin"), intakeId);
    }
    if (action === "no_gst_bill") {
      const next = withStage({ ...draft, gstRate: 0, gstin: "UNREGISTERED", hsnSkipped: draft.hsnSkipped }, { gstin: "none" }, "gstin");
      return afterConfirm(next, intakeId);
    }
    const typed = body.trim().toUpperCase().replace(/\s+/g, "");
    if (validatePartyGstin(typed).ok) {
      return afterConfirm(withStage({ ...draft, gstin: typed }, { gstin: "entered" }, "gstin"), intakeId);
    }
    return showStage(draft, "gstin", intakeId, "GSTIN hai to Enter GSTIN dabaiye, warna Skip GSTIN ya No GST Bill.");
  }

  return { handled: false };
}
