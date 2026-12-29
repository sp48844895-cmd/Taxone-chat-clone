const BUTTON_PAYLOAD =
  /^(confirm_draft|why_draft|cancel_draft|send_pdf|confirm_purchase|edit_purchase|confirm_stock|edit_qty|skip_stock|confirm_pay|change_pay|skip_pay|enter_gstin|skip_gstin|no_gst_bill|save_stock|edit_stock|cancel_stock):([A-Za-z0-9_-]{4,128})(?::[A-Za-z0-9_-]{4,32})?$/;

const BUTTON_KIND_LABELS: Record<string, string> = {
  confirm_draft: "Confirm",
  why_draft: "Kyun / Why",
  cancel_draft: "Cancel",
  send_pdf: "PDF bhejo",
  confirm_purchase: "Confirm Purchase",
  edit_purchase: "Edit Purchase",
  confirm_stock: "Confirm Stock Update",
  edit_qty: "Edit Quantity",
  skip_stock: "Do Not Update Stock",
  confirm_pay: "Confirm Payment",
  change_pay: "Change Payment Mode",
  skip_pay: "Skip Payment Entry",
  enter_gstin: "Enter GSTIN",
  skip_gstin: "Skip GSTIN",
  no_gst_bill: "No GST Bill",
  save_stock: "Save Stock",
  edit_stock: "Edit",
  cancel_stock: "Cancel",
};

const SIMPLE_ID_LABELS: Record<string, string> = {
  hsn_manual: "HSN likhein",
  hsn_category: "Category bataun",
  hsn_skip: "Skip for now",
  btn_confirm: "Confirm",
  btn_yes: "Yes",
  btn_cancel: "Cancel",
  btn_no: "No",
  btn_skip: "Skip",
  btn_kyun: "Kyun",
  btn_why: "Why",
  btn_menu: "Menu",
  btn_undo: "Undo",
  btn_edit: "Edit",
  yes: "Yes",
  no: "No",
};

function payloadKind(raw: string): string | null {
  const match = BUTTON_PAYLOAD.exec(raw.trim());
  return match?.[1] ?? null;
}

/** True when the stored body is a machine button/list payload, not user-typed text. */
export function isMachineButtonBody(body: string): boolean {
  const raw = body.trim();
  if (!raw) return false;
  if (payloadKind(raw)) return true;
  if (/^(btn_|hsn_|opt_)/.test(raw)) return true;
  if (/^(confirm_|cancel_|why_|send_pdf|edit_|skip_|change_|enter_|no_gst|save_stock|edit_stock|cancel_stock)/.test(raw) && raw.includes(":")) return true;
  return false;
}

function humanizeOneLine(line: string): string {
  const raw = line.trim();
  if (!raw) return line;

  const kind = payloadKind(raw);
  if (kind) {
    return BUTTON_KIND_LABELS[kind] ?? raw;
  }

  const simple = SIMPLE_ID_LABELS[raw.toLowerCase()] ?? SIMPLE_ID_LABELS[raw];
  if (simple) return simple;

  const colon = /^([a-z0-9_]+):/i.exec(raw);
  if (colon?.[1]) {
    const key = colon[1].toLowerCase();
    if (BUTTON_KIND_LABELS[key]) return BUTTON_KIND_LABELS[key];
  }

  if (/^opt_\d+$/i.test(raw)) return "Menu option selected";

  return line;
}

const THREAD_BUTTON_ID =
  /^(save_stock|edit_stock|cancel_stock|hsn_|btn_|opt_|confirm_|cancel_|why_|send_pdf|edit_|skip_|change_|enter_|no_gst)/;

/** Button payloads stored under each option bullet in the desk thread. */
export function extractThreadButtons(body: string): { title: string; id: string }[] {
  const lines = body.split("\n").map((line) => line.trim());
  const buttons: { title: string; id: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const bullet = /^•\s+(.+)$/.exec(lines[i]!);
    const next = lines[i + 1] ?? "";
    if (bullet?.[1] && next && next !== bullet[1] && THREAD_BUTTON_ID.test(next)) {
      buttons.push({ title: bullet[1], id: next });
    }
  }
  return buttons;
}

/** User-facing label for inbox thread, client list preview, and notifications. */
export function humanizeMessageBody(body: string): string {
  if (!body.includes("\n")) {
    return humanizeOneLine(body);
  }
  return body
    .split("\n")
    .filter((line) => !/^(save_stock|edit_stock|cancel_stock):[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/.test(line.trim()))
    .map((line) => humanizeOneLine(line))
    .join("\n");
}