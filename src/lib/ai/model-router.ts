export type ModelTier = "haiku" | "sonnet";

export type ModelSelection = {
  tier: ModelTier;
  model: string;
  reason: string;
};

export type ModelRouteOptions = {
  isVoiceTranscript?: boolean;
  isBillOcr?: boolean;
  isRagQuestion?: boolean;
  hasActiveDraft?: boolean;
  env?: Record<string, string | undefined>;
};

export const DEFAULT_HAIKU_MODEL = "claude-haiku-4-5-20251001";
export const DEFAULT_SONNET_MODEL = "claude-sonnet-4-20250514";

/**
 * Automatically routes messages between fast/cheap Claude Haiku and deep Claude Sonnet:
 * - Haiku: simple single-intent messages, greetings, casual chat, read queries, quick clarifications.
 * - Sonnet: multi-item bills, GST calculations, voice/OCR parsing, reversals/explanations,
 *   accounting/GST RAG questions, or long/multi-clause messages.
 */
export function selectModelTier(text: string, options: ModelRouteOptions = {}): ModelSelection {
  const env = options.env ?? process.env;
  const haikuModel = env.ANTHROPIC_HAIKU_MODEL?.trim() || DEFAULT_HAIKU_MODEL;
  const sonnetModel = env.ANTHROPIC_SONNET_MODEL?.trim() || DEFAULT_SONNET_MODEL;

  const trimmed = text.trim();

  if (options.isBillOcr) {
    return { tier: "sonnet", model: sonnetModel, reason: "bill_ocr_vision" };
  }
  if (options.isVoiceTranscript) {
    return { tier: "sonnet", model: sonnetModel, reason: "voice_transcript" };
  }
  if (options.isRagQuestion) {
    return { tier: "sonnet", model: sonnetModel, reason: "gst_accounting_rag" };
  }

  // Complex indicators -> Sonnet
  const hasGstOrTax = /\b(gst|cgst|sgst|igst|tds|rcm|itc|hsn|sac|inclusive|exclusive|plus\s*\d+%|credit\s*note|debit\s*note|contra|journal)\b/i.test(trimmed);
  const hasReversalOrExplain = /\b(reverse|reversal|undo|kyun|explain|samjhao|mismatch|reconcile|gstr|ageing|forecast|margin)\b/i.test(trimmed);
  const multiLineOrLong = trimmed.includes("\n") || trimmed.length > 140;
  const numberMatches = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
  const multiItemOrMultiNumber = numberMatches.length >= 3 || /[,;&+]\s*\d/.test(trimmed) || /\b(aur|and)\b.*\d/i.test(trimmed);

  if (hasGstOrTax) {
    return { tier: "sonnet", model: sonnetModel, reason: "gst_or_complex_voucher" };
  }
  if (hasReversalOrExplain) {
    return { tier: "sonnet", model: sonnetModel, reason: "reversal_or_explanation" };
  }
  if (multiLineOrLong) {
    return { tier: "sonnet", model: sonnetModel, reason: "long_or_multiline" };
  }
  if (multiItemOrMultiNumber) {
    return { tier: "sonnet", model: sonnetModel, reason: "multi_item_or_numbers" };
  }

  return { tier: "haiku", model: haikuModel, reason: "simple_single_intent" };
}
