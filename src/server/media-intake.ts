import { z } from "zod";
import { prisma } from "@/lib/db";
import { selectModelTier } from "@/lib/ai/model-router";
import { aiFetch } from "@/lib/ai-usage/record";
import type { FetchLike } from "@/lib/desk/nlu-ai";
import { captureServerError } from "@/server/monitoring";

export const BillOcrItemSchema = z.object({
  name: z.string().min(1),
  qty: z.number().nullable().optional(),
  unit: z.string().nullable().optional(),
  rate: z.number().nullable().optional(),
  amount: z.number().nullable().optional(),
});

const BillPartySchema = z.object({ name: z.string().default(""), gstin: z.string().default(""), address: z.string().default("") }).nullable().optional();

export const BillOcrSchema = z.object({
  vendorName: z.string().default(""),
  soldBy: BillPartySchema,
  billTo: BillPartySchema,
  billNumber: z.string().default(""),
  billDate: z.string().default(""),
  items: z.array(BillOcrItemSchema).default([]),
  subtotal: z.number().nullable().default(null),
  gstAmount: z.number().nullable().default(null),
  totalAmount: z.number().nullable().default(null),
  gstin: z.string().default(""),
  type: z.enum(["purchase", "expense", "sales"]).default("purchase"),
});

export type BillOcrExtraction = z.infer<typeof BillOcrSchema>;

export type BillOcrResult =
  | { ok: true; data: BillOcrExtraction; model: string; latencyMs: number }
  | { ok: false; error: string };

const BILL_OCR_SYSTEM = [
  "You are an invoice/bill OCR extractor for Indian businesses.",
  "Extract strictly valid JSON matching this schema with NO markdown fences and NO extra commentary:",
  '{"vendorName":"","soldBy":{"name":"","gstin":"","address":""},"billTo":{"name":"","gstin":"","address":""},"billNumber":"","billDate":"YYYY-MM-DD or empty","items":[{"name":"","modelName":"","qty":null,"unit":null,"rate":null,"amount":null}],"subtotal":null,"gstAmount":null,"totalAmount":null,"gstin":"","type":"purchase|expense|sales"}',
  "Copy vendorName, billNumber, and GSTIN exactly as printed. Never invent numbers that are not visible on the bill.",
].join("\n");

const SUPPORTED_VISION_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export async function extractBillFromImage(
  bytes: Buffer,
  mime: string,
  options: { apiKey?: string; caption?: string; fetchImpl?: FetchLike } = {},
): Promise<BillOcrResult> {
  const apiKey = (options.apiKey ?? process.env.ANTHROPIC_API_KEY ?? "").trim();
  if (!apiKey) {
    return { ok: false, error: "ANTHROPIC_API_KEY is not configured" };
  }
  const normalizedMime = mime.split(";")[0]?.trim().toLowerCase() || "image/jpeg";
  if (!SUPPORTED_VISION_MIMES.has(normalizedMime)) {
    return { ok: false, error: "Unsupported image mime type: " + normalizedMime };
  }

  const { model } = selectModelTier(options.caption || "bill photo ocr", { isBillOcr: true });
  // aiFetch records the call's cost and takes the real fetch as an argument.
  // (It used to be passed as the fetch itself, which failed on every call.)
  const transport: FetchLike = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const fetcher = (url: string, init: Parameters<FetchLike>[1]) => aiFetch("image-analyse", "bill-ocr", transport, url, init);
  const startedAt = Date.now();

  try {
    const response = await fetcher("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 900,
        system: BILL_OCR_SYSTEM,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: normalizedMime,
                  data: bytes.toString("base64"),
                },
              },
              {
                type: "text",
                text: options.caption
                  ? "Extract this bill into the JSON schema. User caption: " + options.caption.slice(0, 300)
                  : "Extract this bill into the JSON schema.",
              },
            ],
          },
        ],
      }),
    });

    const latencyMs = Date.now() - startedAt;
    if (!response.ok) {
      return { ok: false, error: "Vision OCR HTTP " + response.status };
    }
    const payload = (await response.json()) as {
      content?: Array<{ type: string; text?: string }>;
    };
    const rawText = payload.content?.find((c) => c.type === "text")?.text?.trim() ?? "";
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { ok: false, error: "Vision OCR did not return JSON" };
    }
    const parsed = BillOcrSchema.safeParse(JSON.parse(jsonMatch[0]));
    if (!parsed.success) {
      return { ok: false, error: "Vision OCR JSON schema mismatch" };
    }
    return { ok: true, data: parsed.data, model, latencyMs };
  } catch (err) {
    captureServerError(err, { stage: "bill_ocr_vision", model });
    return { ok: false, error: err instanceof Error ? err.message : "Vision OCR failed" };
  }
}

export type DuplicateBillCheckResult = {
  isDuplicate: boolean;
  matchedVoucherNumber?: string;
  reason?: string;
  warningText?: string;
};

export function matchDuplicateBillRecord(
  extracted: Pick<BillOcrExtraction, "vendorName" | "billNumber" | "billDate" | "totalAmount">,
  existing: Array<{ voucherNumber: string; partyLedger: string; voucherDate: string; amount: string; narration?: string }>,
): DuplicateBillCheckResult {
  const vendor = extracted.vendorName.trim().toLowerCase();
  const billNo = extracted.billNumber.trim().toLowerCase();
  const billDate = extracted.billDate.trim();
  const total = extracted.totalAmount ?? null;

  for (const row of existing) {
    const rowParty = row.partyLedger.trim().toLowerCase();
    const vendorMatches = Boolean(vendor && rowParty && (rowParty.includes(vendor) || vendor.includes(rowParty)));
    if (!vendorMatches) continue;

    if (billNo && (row.voucherNumber.trim().toLowerCase() === billNo || (row.narration ?? "").toLowerCase().includes(billNo))) {
      return {
        isDuplicate: true,
        matchedVoucherNumber: row.voucherNumber,
        reason: "vendor_and_bill_number",
        warningText:
          "⚠️ *Duplicate Bill Alert:* " +
          extracted.vendorName +
          " ka Bill #" +
          extracted.billNumber +
          " pehle se save hai (" +
          row.voucherNumber +
          "). Dobara confirm karne se pehle check kar lein.",
      };
    }

    const rowAmt = Number(row.amount);
    if (total !== null && Number.isFinite(rowAmt) && Math.abs(rowAmt - total) < 0.01 && billDate && row.voucherDate === billDate) {
      return {
        isDuplicate: true,
        matchedVoucherNumber: row.voucherNumber,
        reason: "vendor_amount_date",
        warningText:
          "⚠️ *Duplicate Bill Alert:* " +
          extracted.vendorName +
          " ke liye " +
          billDate +
          " ko ₹" +
          total.toLocaleString("en-IN") +
          " ki entry (" +
          row.voucherNumber +
          ") pehle se maujood hai.",
      };
    }
  }

  return { isDuplicate: false };
}

export async function checkDuplicateBill(clientId: string, extracted: BillOcrExtraction): Promise<DuplicateBillCheckResult> {
  if (!extracted.vendorName.trim()) return { isDuplicate: false };
  const recent = await prisma.voucherDraft.findMany({
    where: {
      clientId,
      status: { not: "CANCELLED" },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { voucherNumber: true, partyLedger: true, voucherDate: true, amount: true, narration: true },
  });
  return matchDuplicateBillRecord(extracted, recent);
}

export type VoiceTranscriptionResult =
  | { ok: true; text: string; provider: "openai_whisper" | "custom_stt" }
  | { ok: false; reason: "stt_not_configured" | "stt_error"; message: string };

export async function transcribeVoiceNote(
  bytes: Buffer,
  mime: string,
  options: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
): Promise<VoiceTranscriptionResult> {
  const env = options.env ?? process.env;
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  const openAiKey = env.OPENAI_API_KEY?.trim();
  const customSttUrl = env.VOICE_STT_URL?.trim();

  if (!openAiKey && !customSttUrl) {
    return {
      ok: false,
      reason: "stt_not_configured",
      message:
        "🎙️ Voice note receive hua, lekin is server par abhi Voice STT key (OPENAI_API_KEY ya VOICE_STT_URL) enabled nahi hai.\n\nTab tak aap apni entry text mein likh kar bhej sakte hain (jaise: _Ramesh se 5000 cash mila_).",
    };
  }

  const cleanMime = mime.split(";")[0]?.trim() || "audio/ogg";
  const ext = cleanMime.includes("mp4") || cleanMime.includes("m4a") ? "m4a" : cleanMime.includes("mpeg") ? "mp3" : "ogg";

  try {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: cleanMime }), "voice." + ext);

    if (openAiKey) {
      form.append("model", env.OPENAI_WHISPER_MODEL?.trim() || "whisper-1");
      form.append("prompt", "Indian business accounting in Hinglish/Hindi: party names, rupees, cash, bank, UPI, GST, cement, stock, sale, purchase, receipt, payment.");
      const res = await fetcher("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: "Bearer " + openAiKey },
        body: form,
      });
      if (!res.ok) {
        return { ok: false, reason: "stt_error", message: "🎙️ Voice note samajhne mein dikkat aayi (STT HTTP " + res.status + "). Kripya text mein likh kar bhej dein." };
      }
      const data = (await res.json()) as { text?: string };
      const text = (data.text ?? "").trim();
      if (!text) {
        return { ok: false, reason: "stt_error", message: "🎙️ Voice note mein awaaz clear nahi thi. Kripya dobara bolein ya text mein likh dein." };
      }
      return { ok: true, text, provider: "openai_whisper" };
    }

    const res = await fetcher(customSttUrl!, { method: "POST", body: form });
    if (!res.ok) {
      return { ok: false, reason: "stt_error", message: "🎙️ Voice transcription service abhi busy hai. Kripya text mein likh kar bhej dein." };
    }
    const data = (await res.json()) as { text?: string; transcript?: string };
    const text = (data.text ?? data.transcript ?? "").trim();
    if (!text) {
      return { ok: false, reason: "stt_error", message: "🎙️ Voice note clear nahi tha. Kripya text mein likh kar bhej dein." };
    }
    return { ok: true, text, provider: "custom_stt" };
  } catch (err) {
    captureServerError(err, { stage: "voice_transcription" });
    return { ok: false, reason: "stt_error", message: "🎙️ Voice note padhne mein technical error aaya. Kripya text mein likh dein." };
  }
}
