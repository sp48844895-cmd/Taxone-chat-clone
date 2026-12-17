import { aiFetch } from "@/lib/ai-usage/record";
import { extractionSchema, indiaDate, ruleExtract, type EntryDraft, type Extraction, type NluContext } from "./nlu";

/** The model call is plain fetch so tests can hand in a fake. */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export type AiSettings = {
  apiKey: string;
  mode: string;
  model: string;
  timeoutMs: number;
};

export type Understanding = { extraction: Extraction; source: "ai" | "rules"; model?: string; error?: string };

const DEFAULT_MODELS = ["claude-sonnet-4-6", "claude-haiku-4-5"];

export function aiSettingsFromEnv(env: Record<string, string | undefined> = process.env): AiSettings {
  return {
    apiKey: (env.ANTHROPIC_API_KEY ?? "").trim(),
    mode: (env.AI_MODE ?? "mock").trim().toLowerCase(),
    model: (env.ANTHROPIC_MODEL ?? "").trim(),
    timeoutMs: Number(env.ANTHROPIC_TIMEOUT_MS ?? "") || 15000,
  };
}

export function aiEnabled(settings: AiSettings): boolean {
  return settings.mode === "live" && settings.apiKey.length > 0;
}

const TOOL = {
  name: "record_message",
  description: "Record what the customer's WhatsApp message means for their accounts books.",
  input_schema: {
    type: "object",
    properties: {
      intent: {
        type: "string",
        enum: ["sale", "purchase", "payment", "receipt", "add_client", "report", "help", "greeting", "cancel", "confirm", "deny", "clarify_reply", "income", "expense", "unknown"],
      },
      kind_certain: { type: "boolean", description: "False when the entry type is a guess (money came in or went out, but sale vs payment is not said)." },
      party: { type: ["string", "null"], description: "Party / firm / person name, copied exactly as the customer wrote it (same spelling and capital letters), e.g. Ayush Enterprises." },
      amount: { type: ["number", "null"], description: "Rupees as a number. 1 lac = 100000, 50k = 50000, dedh lakh = 150000." },
      gst_rate: { type: ["number", "null"], description: "GST percent, e.g. 18. 0 when they say no GST." },
      amount_includes_gst: { type: ["boolean", "null"], description: "true if the amount already includes GST (milake, inclusive, total), false if GST is on top (plus, extra, +18%), null if not said." },
      invoice_no: { type: ["string", "null"] },
      date: { type: ["string", "null"], description: "YYYY-MM-DD. Resolve aaj/kal/parso against today; kal in past tense (aaya tha, diya) is yesterday." },
      payment_mode: { type: ["string", "null"], enum: ["cash", "bank", "credit", null] },
      gstin: { type: ["string", "null"] },
      phone: { type: ["string", "null"] },
      email: { type: ["string", "null"] },
      report_kind: { type: ["string", "null"], enum: ["sales", "purchases", "outstanding", "bank", "gst", null] },
      category: { type: ["string", "null"], description: "For income / expense only: a short category such as Fuel, Rent, Salary, Food & Tea, Travel, Interest." },
      received_amount: {
        type: ["number", "null"],
        description: "Sale or purchase bill only: rupees already received from the party (sale) or paid to the party (purchase) at bill time, i.e. advance or part payment. '2 lakh ka bill bana, party ne 1 lakh de diya' -> amount 200000, received_amount 100000. Null when not said.",
      },
      received_full: { type: ["boolean", "null"], description: "Sale or purchase bill only: true when they say the whole bill was paid at bill time (poora payment mil gaya, full paid)." },
    },
    required: ["intent"],
  },
} as const;

function describeDraft(draft: EntryDraft | null): string {
  if (!draft) {
    return "none";
  }
  const parts = [
    "type=" + (draft.kind || "?"),
    "party=" + (draft.party || "?"),
    "amount=" + (draft.amount ?? "?"),
    "gst_rate=" + (draft.gstRate ?? "?"),
    "amount_includes_gst=" + (draft.gstIncluded ?? "?"),
    "date=" + (draft.date || "?"),
    "received_amount=" + (draft.receivedFull ? "full" : draft.received ?? "?"),
  ];
  const asking = draft.asking ? " The bot just asked about: " + draft.asking + "." : " The bot showed the summary and asked for haan to save.";
  return parts.join(", ") + "." + asking + " (type in = money came from the party, out = money went to the party)";
}

export function systemPrompt(context: NluContext): string {
  const today = indiaDate(context.now);
  return [
    "You read WhatsApp messages from a small Indian business owner who keeps their accounts (Tally-style books) by chatting with a bot.",
    "Messages are in Hinglish, Hindi or English, often casual and with typos. Today is " + today + " (India).",
    "Call record_message exactly once with what the latest message means.",
    "Intents: sale (they sold / billed a customer), purchase (they bought / got a supplier bill), receipt (money received from a party),",
    "payment (money paid to a party), add_client (save a party's contact details), report (they ask for a summary/report/hisab),",
    "help, greeting, cancel, confirm (haan/yes to save the shown summary), deny (nahi to the summary), clarify_reply (an answer to the bot's question or a correction to the pending entry),",
    "income (money that came in and is not a sale to a party: own salary, interest, rent received, commission, refund, gift),",
    "expense (day-to-day spending that is not a supplier purchase bill: petrol, rent paid, chai, electricity, staff salary, travel, repairs, recharge), unknown.",
    "Rules:",
    "- 'X se 1 lac aaya' with GST mentioned ('+ 18% gst') is a sale to party X: intent sale, kind_certain=true. 'X ko 1 lac diya + 18% gst' is a purchase from X.",
    "- Without any GST, 'X se 1 lac aaya' does not say whether it was a sale or a payment received: use intent receipt with kind_certain=false. 'X ko 50k diya' is the same for out: payment with kind_certain=false.",
    "- The amount is before GST unless they say it includes GST (milake, including, inclusive, total).",
    "- Only set kind_certain=true when the type is clear (sale, bill banaya, becha, purchase, kharida, payment mila, payment diya, receipt).",
    "- Mentioning GST or a percent inside an entry does not make it a report. Report only when they ask to see a summary/report/statement.",
    "- '1 lac aaya + 18% gst' means amount 100000 with GST on top: amount_includes_gst=false, gst_rate=18.",
    "- When there is a pending entry and the message answers the bot's question or corrects a value (e.g. 'amount to 1 lac bola bhai', 'sale hai', 'milake', 'pehle wala'), use clarify_reply (or the entry type if they name it) and fill only the fields the message gives.",
    "- When the message names or answers the entry type (sale hai, payment tha, purchase), set intent to that type with kind_certain=true instead of clarify_reply.",
    "- A bill with money taken at the same time ('2 lakh ka bill bana aur party ne 1 lakh de diya', '50k advance mila') stays a sale (or purchase): amount is the bill amount and received_amount is the advance / part payment.",
    "- A statement with an amount ('Ramesh ka 5000 baki hai', 'Suresh ko 2000 dena hai') is not a report. Use report only when they clearly ask to see a summary, hisab, list, details or statement.",
    "- When you cannot tell what entry the customer wants, use unknown. Do not guess a report for it.",
    "- Never invent values. Leave fields null when not said.",
    "- Do not correct, translate or respell anything. Copy party names exactly as written, even if they look misspelled. Copy the amount exactly as written.",
    "- Keep the full party name exactly as written, including words like Party, Customer, Supplier, Traders (e.g. 'sale to Test Party' -> party 'Test Party').",
  ].join("\n") +
    "\n\nPending entry: " + describeDraft(context.draft);
}

function userContent(text: string, context: NluContext): string {
  const history = context.history
    .slice(-6)
    .map((line) => (line.from === "customer" ? "Customer: " : "Bot: ") + line.text.slice(0, 400))
    .join("\n");
  return (history ? "Recent chat:\n" + history + "\n\n" : "") + "Latest customer message:\n" + text.slice(0, 1000);
}

/** Reads the tool call out of an Anthropic Messages API response. */
export function readToolInput(payload: unknown): Extraction | null {
  const content = (payload as { content?: unknown })?.content;
  if (!Array.isArray(content)) {
    return null;
  }
  const block = content.find((item) => item && typeof item === "object" && (item as { type?: string }).type === "tool_use");
  if (!block) {
    return null;
  }
  const input = { ...((block as { input?: Record<string, unknown> }).input ?? {}) };
  for (const key of Object.keys(input)) {
    if (input[key] === "" || input[key] === "null") input[key] = null;
  }
  if (typeof input.amount === "string") {
    const amount = Number(String(input.amount).replace(/[,₹\s]/g, ""));
    input.amount = Number.isFinite(amount) && amount > 0 ? amount : null;
  }
  if (typeof input.gst_rate === "string") {
    const rate = Number(String(input.gst_rate).replace(/%/g, ""));
    input.gst_rate = Number.isFinite(rate) ? rate : null;
  }
  const parsed = extractionSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** Keeps the model honest on the cases the rules know for sure. */
function reconcile(ai: Extraction, rules: Extraction): Extraction {
  const result = { ...ai };
  const entry = ["sale", "purchase", "payment", "receipt"];
  // "X se 1 lac aaya": the rules know no type word was used, so the type must be asked.
  if (entry.includes(result.intent) && entry.includes(rules.intent) && rules.kind_certain === false && result.kind_certain !== false) {
    const inbound = rules.intent === "receipt";
    if ((inbound && (result.intent === "sale" || result.intent === "receipt")) || (!inbound && (result.intent === "purchase" || result.intent === "payment"))) {
      result.kind_certain = false;
    }
  }
  // "sale hai" in answer to the type question: the model may call it clarify_reply.
  if (result.intent === "clarify_reply" && entry.includes(rules.intent) && rules.kind_certain === true) {
    result.intent = rules.intent;
    result.kind_certain = true;
  }
  // "sale to Test Party": keep the full name when the model drops a trailing Party/Customer/Supplier word.
  if (result.party && rules.party && rules.party.toLowerCase().startsWith(result.party.trim().toLowerCase() + " ")) {
    const rest = rules.party.slice(result.party.trim().length).trim().toLowerCase();
    if (/^(party|customer|supplier)$/.test(rest)) {
      result.party = rules.party;
    }
  }
  // A clear sale / purchase / receipt / payment stays in the books even if the model calls it income or expense.
  if ((result.intent === "income" || result.intent === "expense") && entry.includes(rules.intent) && rules.kind_certain === true) {
    result.intent = rules.intent;
    result.kind_certain = true;
  }
  if (entry.includes(result.intent) && result.kind_certain == null) {
    result.kind_certain = true;
  }
  // Party names stay as the customer typed them: when the rules read a name from the message, its spelling and capitals win.
  if (rules.party && result.party && rules.party.trim().toLowerCase() !== result.party.trim().toLowerCase()) {
    result.party = rules.party;
  } else if (rules.party && result.party) {
    result.party = rules.party;
  }
  // "2 lakh ka bill, 1 lakh mila": the rules split the bill amount from the part payment, so they win on both.
  if (rules.received_amount != null || rules.received_full) {
    result.received_amount = rules.received_amount ?? null;
    result.received_full = rules.received_full ?? null;
    if (entry.includes(rules.intent) && (rules.intent === "sale" || rules.intent === "purchase") && rules.kind_certain === true) {
      result.intent = rules.intent;
      result.kind_certain = true;
    }
  } else if (result.received_amount != null && result.amount != null && result.received_amount === result.amount && !rules.received_full) {
    // The model read the bill amount twice; nothing was said about a part payment.
    result.received_amount = null;
  }
  // The amount written in the message wins over the model's reading.
  if (rules.amount && result.amount && rules.amount !== result.amount) {
    result.amount = rules.amount;
  }
  return result;
}

export async function understandMessage(
  text: string,
  context: NluContext,
  options: { settings?: AiSettings; fetchImpl?: FetchLike } = {},
): Promise<Understanding> {
  const rules = ruleExtract(text, context);
  const settings = options.settings ?? aiSettingsFromEnv();
  if (!aiEnabled(settings)) {
    return { extraction: rules, source: "rules" };
  }
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const models = [settings.model, ...DEFAULT_MODELS].filter((item, index, all) => item && all.indexOf(item) === index);
  let lastError = "";
  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await aiFetch("message-parse", "understand-message", fetchImpl, "https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": settings.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 600,
          temperature: 0,
          system: systemPrompt(context),
          tools: [TOOL],
          tool_choice: { type: "tool", name: TOOL.name },
          messages: [{ role: "user", content: userContent(text, context) }],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = model + ": HTTP " + response.status + " " + (await response.text()).slice(0, 200);
        if (response.status === 401 || response.status === 403) {
          break;
        }
        continue;
      }
      const extraction = readToolInput(await response.json());
      if (!extraction) {
        lastError = model + ": no usable tool output";
        continue;
      }
      return { extraction: reconcile(extraction, rules), source: "ai", model };
    } catch (error) {
      lastError = model + ": " + (error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  return { extraction: rules, source: "rules", error: lastError };
}
