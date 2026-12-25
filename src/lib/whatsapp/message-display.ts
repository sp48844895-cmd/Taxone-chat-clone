const BUTTON_PAYLOAD =
  /^(confirm_draft|why_draft|cancel_draft|send_pdf|confirm_purchase|edit_purchase|confirm_stock|edit_qty|skip_stock|confirm_pay|change_pay|skip_pay|enter_gstin|skip_gstin|no_gst_bill):([A-Za-z0-9_-]{4,128})$/;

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
  if (/^(confirm_|cancel_|why_|send_pdf|edit_|skip_|change_|enter_|no_gst)/.test(raw) && raw.includes(":")) return true;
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

/** User-facing label for inbox thread, client list preview, and notifications. */
export function humanizeMessageBody(body: string): string {
  if (!body.includes("\n")) {
    return humanizeOneLine(body);
  }
  return body
    .split("\n")
    .map((line) => humanizeOneLine(line))
    .join("\n");
}