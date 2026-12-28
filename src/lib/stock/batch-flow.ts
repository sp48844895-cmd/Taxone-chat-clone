import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";
import { suggestHsnForProduct } from "@/lib/accounting/hsn";

import { applySpecEdit, cleanStockProductName, readFreeItem, readSpecEdit, type ItemSpec } from "./parse";
import { nameScore } from "./match";
import {
  AMBIGUOUS_SAVE_STOCK,
  batchHsnChoiceButtons,
  canSaveBatchItem,
  isBareSaveStockText,
  looksLikeCopiedBatchCard,
  parseHsnChoiceButton,
  parseStockBatchButton,
  refreshBatchItem,
  sanitizeStockCategory,
  type BatchHsnState,
  type StockBatchItem,
  type StockBatchButton,
  type StockMultiBatchAction,
} from "./stock-batch";

const SKIP_HSN = /^(hsn_skip|skip(\s+hsn)?(\s*&?\s*save)?|skip for now|abhi skip|baad mein|baad me)$/i;

export type BatchReply =
  | { kind: "text"; text: string }
  | { kind: "buttons"; text: string; buttons: StockBatchButton[]; footer?: string }
  | { kind: "card"; itemId: string };

export type BatchTurnResult = {
  action: StockMultiBatchAction;
  replies: BatchReply[];
  saves: Array<{ itemId: string; spec: ItemSpec }>;
  duplicate: boolean;
  kind: "handled" | "unclear" | "unrelated";
};

export { sanitizeStockCategory, explicitItemCategory } from "./stock-batch";

function awaitingHsn(state: BatchHsnState): boolean {
  return (
    state === "awaiting_hsn_choice" ||
    state === "awaiting_hsn_code" ||
    state === "awaiting_category" ||
    state === "awaiting_hsn_confirmation"
  );
}

function phaseToHsnState(phase: ItemSpec["hsnPhase"]): BatchHsnState | null {
  switch (phase) {
    case "ask":
      return "awaiting_hsn_code";
    case "options":
      return "awaiting_hsn_choice";
    case "category":
      return "awaiting_category";
    case "confirm":
      return "awaiting_hsn_confirmation";
    case "":
    case undefined:
      return null;
    default: {
      const exhaustive: never = phase;
      return exhaustive;
    }
  }
}

export function itemHsnState(item: StockBatchItem): BatchHsnState {
  if (item.status === "saved") return "saved";
  if (item.status === "cancelled") return "cancelled";
  if (item.hsnState && awaitingHsn(item.hsnState)) return item.hsnState;
  const fromPhase = phaseToHsnState(item.spec.hsnPhase);
  if (fromPhase) return fromPhase;
  if (item.hsnState === "ready_to_save" || canSaveBatchItem(item.spec)) return "ready_to_save";
  return "idle";
}

export function batchHsnChoicePrompt(name: string): string {
  return (
    name +
    " ka HSN/SAC code bata dijiye.\nNahi pata ho to category bata sakte hain, ya ‘Skip HSN & Save’ se abhi save kar sakte hain."
  );
}

export function batchSavedSkipMessage(name: string): string {
  return "✅ " + name + " stock mein save ho gaya. HSN baad mein edit karke add kar sakte hain.";
}

export function hsnChoiceReply(name: string): BatchReply {
  return {
    kind: "buttons",
    text: batchHsnChoicePrompt(name),
    buttons: batchHsnChoiceButtons(),
  };
}

function patchItem(action: StockMultiBatchAction, itemId: string, patch: Partial<StockBatchItem>): StockMultiBatchAction {
  return {
    ...action,
    items: action.items.map((row) => (row.id === itemId ? { ...row, ...patch } : row)),
  };
}

function skipSpec(spec: ItemSpec): ItemSpec {
  return { ...spec, hsn: "", hsnConfirmed: false, hsnSkipped: true, hsnSuggested: "", hsnPhase: "", gstRate: 0 };
}

function markSaved(action: StockMultiBatchAction, itemId: string, spec: ItemSpec): StockMultiBatchAction {
  return patchItem(action, itemId, {
    spec,
    status: "saved",
    hsnState: "saved",
  });
}

function skipAndSave(action: StockMultiBatchAction, item: StockBatchItem): BatchTurnResult {
  if (item.status === "saved") {
    return { action, replies: [], saves: [], duplicate: false, kind: "handled" };
  }
  const spec = skipSpec(item.spec);
  const next = { ...markSaved(action, item.id, spec), focusId: undefined, editId: undefined };
  return {
    action: next,
    replies: [{ kind: "text", text: batchSavedSkipMessage(spec.name) }],
    saves: [{ itemId: item.id, spec }],
    duplicate: false,
    kind: "handled",
  };
}

function saveWithSpec(action: StockMultiBatchAction, item: StockBatchItem, spec: ItemSpec): BatchTurnResult {
  if (item.status === "saved") {
    return { action, replies: [], saves: [], duplicate: false, kind: "handled" };
  }
  const next = { ...markSaved(action, item.id, spec), focusId: undefined, editId: undefined };
  const text = spec.hsnSkipped
    ? batchSavedSkipMessage(spec.name)
    : "✅ " + spec.name + " stock mein save ho gaya.";
  return {
    action: next,
    replies: [{ kind: "text", text }],
    saves: [{ itemId: item.id, spec }],
    duplicate: false,
    kind: "handled",
  };
}

function openHsnChoice(action: StockMultiBatchAction, item: StockBatchItem): BatchTurnResult {
  const next = patchItem(action, item.id, {
    spec: { ...item.spec, hsnPhase: "options" },
    hsnState: "awaiting_hsn_choice",
  });
  next.focusId = item.id;
  next.editId = undefined;
  return {
    action: next,
    replies: [hsnChoiceReply(item.spec.name)],
    saves: [],
    duplicate: false,
    kind: "handled",
  };
}

function sanitizeActionNames(action: StockMultiBatchAction): StockMultiBatchAction {
  return {
    ...action,
    items: action.items.map((row) => {
      const name = cleanStockProductName(row.spec.name);
      return name && name !== row.spec.name ? { ...row, spec: { ...row.spec, name } } : row;
    }),
  };
}

function activeBatchItems(action: StockMultiBatchAction): StockBatchItem[] {
  return action.items.filter((row) => row.status !== "saved" && row.status !== "cancelled");
}

function resolveBareSave(action: StockMultiBatchAction): BatchTurnResult {
  const active = activeBatchItems(action);
  if (active.length === 1) {
    return applyItemButton(action, { kind: "save", itemId: active[0]!.id });
  }
  if (active.length > 1) {
    return {
      action,
      replies: [{ kind: "text", text: AMBIGUOUS_SAVE_STOCK }],
      saves: [],
      duplicate: false,
      kind: "handled",
    };
  }
  return { action, replies: [], saves: [], duplicate: false, kind: "handled" };
}

function applyItemButton(
  action: StockMultiBatchAction,
  btn: { kind: "save" | "edit" | "cancel"; itemId: string },
): BatchTurnResult {
  const item = action.items.find((row) => row.id === btn.itemId);
  if (!item || item.status === "saved" || item.status === "cancelled") {
    return { action, replies: [], saves: [], duplicate: false, kind: "handled" };
  }
  switch (btn.kind) {
    case "cancel": {
      const next = patchItem(action, item.id, { status: "cancelled", hsnState: "cancelled" });
      if (next.focusId === item.id) next.focusId = undefined;
      if (next.editId === item.id) next.editId = undefined;
      return {
        action: next,
        replies: [{ kind: "text", text: "❌ " + item.spec.name + " cancel — stock me save nahi hoga." }],
        saves: [],
        duplicate: false,
        kind: "handled",
      };
    }
    case "edit":
      return {
        action: { ...action, focusId: item.id, editId: item.id },
        replies: [
          {
            kind: "text",
            text: "✏️ " + item.spec.name + " mein kya badalna hai? Jaise: qty 50, purchase 400, sale 500, hsn 9401.",
          },
        ],
        saves: [],
        duplicate: false,
        kind: "handled",
      };
    case "save":
      if (canSaveBatchItem(item.spec)) return saveWithSpec(action, item, item.spec);
      return openHsnChoice(action, item);
    default: {
      const exhaustive: never = btn.kind;
      return exhaustive;
    }
  }
}

function applyEditText(action: StockMultiBatchAction, item: StockBatchItem, body: string): BatchTurnResult | null {
  const edit = readSpecEdit(body);
  if (edit) {
    const spec = applySpecEdit(item.spec, edit);
    const nextItem = refreshBatchItem({ ...item, spec, hsnState: canSaveBatchItem(spec) ? "ready_to_save" : itemHsnState(item) === "awaiting_hsn_choice" ? "awaiting_hsn_choice" : "idle" });
    const next = { ...patchItem(action, item.id, nextItem), editId: undefined };
    return { action: next, replies: [{ kind: "card", itemId: item.id }], saves: [], duplicate: false, kind: "handled" };
  }
  const again = readFreeItem(body);
  if (again && again.name && nameScore(again.name, item.spec.name) >= 0.6) {
    const merged = { ...item.spec };
    for (const key of ["unit", "salePrice", "purchasePrice", "opening", "hsn", "gstRate"] as const) {
      if (again[key] !== null && again[key] !== "") (merged as Record<string, unknown>)[key] = again[key];
    }
    if (merged.hsn) merged.hsnConfirmed = true;
    const nextItem = refreshBatchItem({ ...item, spec: merged });
    const next = { ...patchItem(action, item.id, nextItem), editId: undefined };
    return { action: next, replies: [{ kind: "card", itemId: item.id }], saves: [], duplicate: false, kind: "handled" };
  }
  return null;
}

function applyFocusText(action: StockMultiBatchAction, item: StockBatchItem, body: string): BatchTurnResult {
  const state = itemHsnState(item);

  if (SKIP_HSN.test(body) && awaitingHsn(state)) {
    return skipAndSave(action, item);
  }

  if (/^\d{4,8}$/.test(body) && (state === "awaiting_hsn_choice" || state === "awaiting_hsn_code" || state === "awaiting_hsn_confirmation")) {
    const spec = { ...item.spec, hsn: body, hsnConfirmed: true, hsnSkipped: false, hsnPhase: "" as const };
    if (canSaveBatchItem(spec)) return saveWithSpec(action, item, spec);
    const next = patchItem(action, item.id, { spec, hsnState: "ready_to_save", status: "ready" });
    return {
      action: { ...next, focusId: undefined },
      replies: [{ kind: "card", itemId: item.id }],
      saves: [],
      duplicate: false,
      kind: "handled",
    };
  }

  if (state === "awaiting_category") {
    const category = sanitizeStockCategory(body, action.items.map((row) => row.spec.name));
    if (!category) {
      return {
        action,
        replies: [{ kind: "text", text: item.spec.name + " ki category short mein likhiye, jaise: furniture." }],
        saves: [],
        duplicate: false,
        kind: "handled",
      };
    }
    const suggestion = suggestHsnForProduct(category, undefined, category);
    if (suggestion) {
      const spec = { ...item.spec, category, hsnSuggested: suggestion.hsn, hsnPhase: "confirm" as const };
      const next = patchItem(action, item.id, { spec, hsnState: "awaiting_hsn_confirmation" });
      next.focusId = item.id;
      return {
        action: next,
        replies: [
          {
            kind: "text",
            text: item.spec.name + " ke liye HSN *" + suggestion.hsn + "* suggest hai. Haan bolein, ya code khud likhein.",
          },
        ],
        saves: [],
        duplicate: false,
        kind: "handled",
      };
    }
    const spec = { ...item.spec, category };
    const next = patchItem(action, item.id, { spec, hsnState: "awaiting_hsn_choice" });
    next.focusId = item.id;
    return {
      action: next,
      replies: [hsnChoiceReply(item.spec.name)],
      saves: [],
      duplicate: false,
      kind: "handled",
    };
  }

  if (state === "awaiting_hsn_confirmation") {
    if (isAffirmativeConfirm(body) && item.spec.hsnSuggested) {
      const spec = { ...item.spec, hsn: item.spec.hsnSuggested, hsnConfirmed: true, hsnSkipped: false, hsnPhase: "" as const };
      if (canSaveBatchItem(spec)) return saveWithSpec(action, item, spec);
    }
    if (isNegativeCancel(body)) {
      return openHsnChoice({ ...action, focusId: item.id }, { ...item, hsnState: "idle" });
    }
  }

  if (action.editId === item.id) {
    const edited = applyEditText(action, item, body);
    if (edited) return edited;
  }

  if (awaitingHsn(state)) {
    return {
      action,
      replies: [hsnChoiceReply(item.spec.name)],
      saves: [],
      duplicate: false,
      kind: "handled",
    };
  }

  const edited = applyEditText(action, item, body);
  if (edited) return edited;

  return {
    action,
    replies: [{ kind: "text", text: item.spec.name + " ke card par Save / Edit use karein." }],
    saves: [],
    duplicate: false,
    kind: "handled",
  };
}

function saveReadyOnly(action: StockMultiBatchAction): BatchTurnResult {
  const ready = action.items.filter((row) => row.status !== "saved" && row.status !== "cancelled" && canSaveBatchItem(row.spec));
  if (!ready.length) {
    return resolveBareSave(action);
  }
  let next = action;
  const saves: Array<{ itemId: string; spec: ItemSpec }> = [];
  const replies: BatchReply[] = [];
  for (const row of ready) {
    next = markSaved(next, row.id, row.spec);
    saves.push({ itemId: row.id, spec: row.spec });
    replies.push({ kind: "text", text: "✅ " + row.spec.name + " stock mein save ho gaya." });
  }
  next = { ...next, focusId: undefined };
  return { action: next, replies, saves, duplicate: false, kind: "handled" };
}

function focusedItem(action: StockMultiBatchAction): StockBatchItem | undefined {
  if (action.focusId) {
    const hit = action.items.find((row) => row.id === action.focusId);
    if (hit && hit.status !== "saved" && hit.status !== "cancelled") return hit;
  }
  return action.items.find((row) => awaitingHsn(itemHsnState(row)));
}

/** One inbound WhatsApp body → at most one purposeful batch reply (plus independent saves). */
export function applyMultiBatchTurn(action: StockMultiBatchAction, event: { body: string; eventId?: string }): BatchTurnResult {
  const eventId = (event.eventId || "").trim();
  if (eventId && action.lastEventId === eventId) {
    return { action, replies: [], saves: [], duplicate: true, kind: "handled" };
  }
  const claimed: StockMultiBatchAction = sanitizeActionNames(eventId ? { ...action, lastEventId: eventId } : { ...action });
  const body = event.body.trim();
  if (!body) {
    return { action: claimed, replies: [], saves: [], duplicate: false, kind: "unclear" };
  }

  const btn = parseStockBatchButton(body);
  if (btn) return applyItemButton(claimed, btn);

  if (isBareSaveStockText(body) || looksLikeCopiedBatchCard(body)) {
    return resolveBareSave(claimed);
  }

  const hsnChoice = parseHsnChoiceButton(body);
  if (hsnChoice) {
    const item = focusedItem(claimed);
    if (!item) {
      return { action: claimed, replies: [], saves: [], duplicate: false, kind: "handled" };
    }
    if (hsnChoice === "hsn_skip") return skipAndSave(claimed, item);
    if (hsnChoice === "hsn_manual") {
      const next = patchItem(claimed, item.id, { spec: { ...item.spec, hsnPhase: "ask" }, hsnState: "awaiting_hsn_code" });
      next.focusId = item.id;
      return {
        action: next,
        replies: [{ kind: "text", text: item.spec.name + " ka HSN code likhiye (4–8 digit)." }],
        saves: [],
        duplicate: false,
        kind: "handled",
      };
    }
    const next = patchItem(claimed, item.id, { spec: { ...item.spec, hsnPhase: "category" }, hsnState: "awaiting_category" });
    next.focusId = item.id;
    return {
      action: next,
      replies: [{ kind: "text", text: item.spec.name + " ki category kya hai? Jaise: furniture, appliances." }],
      saves: [],
      duplicate: false,
      kind: "handled",
    };
  }

  const focus = focusedItem(claimed);
  if (focus && awaitingHsn(itemHsnState(focus))) {
    return applyFocusText(claimed, focus, body);
  }

  if (isNegativeCancel(body)) {
    return {
      action: {
        ...claimed,
        items: claimed.items.map((row) =>
          row.status === "saved" ? row : { ...row, status: "cancelled" as const, hsnState: "cancelled" as const },
        ),
        focusId: undefined,
        editId: undefined,
      },
      replies: [{ kind: "text", text: "Theek hai, multi-stock entry cancel kar di. Kuch save nahi hua." }],
      saves: [],
      duplicate: false,
      kind: "handled",
    };
  }

  if (claimed.editId) {
    const editing = claimed.items.find((row) => row.id === claimed.editId);
    if (editing && editing.status !== "saved" && editing.status !== "cancelled") {
      return applyFocusText(claimed, editing, body);
    }
  }

  if (isAffirmativeConfirm(body) || /^(save|confirm)$/i.test(body)) {
    return saveReadyOnly(claimed);
  }

  const pending = focusedItem(claimed) ?? claimed.items.find((row) => row.status !== "saved" && row.status !== "cancelled");
  if (pending) {
    const state = itemHsnState(pending);
    const replies: BatchReply[] = awaitingHsn(state)
      ? [hsnChoiceReply(pending.spec.name)]
      : [{ kind: "text", text: pending.spec.name + " ke card par Save / Edit / Cancel dabayein, ya naya stock list bhejein." }];
    return { action: claimed, replies, saves: [], duplicate: false, kind: "handled" };
  }

  return { action: claimed, replies: [], saves: [], duplicate: false, kind: "unclear" };
}
