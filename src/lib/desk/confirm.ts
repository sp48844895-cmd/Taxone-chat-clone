/**
 * Natural Hinglish / English answers to "Save karun? haan / cancel".
 * A reply confirms only when every word is a yes / save word, so a reply that also
 * changes something ("ok rate 15 kar do", "haan date kal kar do") is left for the edit readers.
 */

const CONFIRM_EMOJI = /[\u{1F44D}\u2705\u2714]/u;
const CANCEL_EMOJI = /[\u274C\u2716]/u;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[\u{1F44D}\u2705\u2714\u274C\u2716\uFE0F]/gu, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Yes words: at least one of these must be there (or a thumbs up / tick). */
const YES = new Set([
  "haan", "han", "ha", "haa", "haaa", "haanji", "hn", "yes", "yeah", "yep", "yup", "y", "ok", "okay", "okk", "okies", "oky", "done",
  "confirm", "confirmed", "ji", "bilkul", "thik", "theek", "tik", "tek", "sahi", "correct", "right", "proceed", "ahead", "sure",
]);

/** Action words that, with or without a yes word, mean "save it": "kar do", "save kar do", "add karo", "bana do". */
const DO = new Set(["kar", "karo", "kardo", "krdo", "kariye", "kijiye", "kijiye", "kijiyega", "kardijiye", "save", "add", "banao", "bana", "banado", "daal", "dal", "daalo", "dalo", "daaldo", "daldo", "do", "dedo", "de", "rakho", "rakh", "entry", "post", "submit"]);

/** Words allowed next to the yes / do words without changing the meaning. */
const FILLER = new Set([
  "hai", "hain", "he", "h", "ji", "bhai", "bhaiya", "sir", "please", "plz", "pls", "go", "isko", "ise", "is", "ye", "yeh", "isko", "ab",
  "lo", "to", "toh", "bas", "bilkul", "sab", "sahi", "theek", "thik", "kar", "le", "lo", "chalo", "chalega", "fine", "good", "great", "perfect", "thank", "thanks", "you", "it", "this", "ahead",
]);

const NEGATIVE = new Set(["nahi", "nahin", "nhi", "nai", "no", "not", "mat", "cancel", "skip", "galat", "wrong", "ruko", "stop", "chhodo", "chodo"]);

export function isAffirmativeConfirm(text: string): boolean {
  const raw = text.trim();
  if (!raw || raw.length > 60) return false;
  const list = words(raw);
  const emoji = CONFIRM_EMOJI.test(raw);
  if (CANCEL_EMOJI.test(raw)) return false;
  if (!list.length) return emoji;
  if (list.some((word) => /\d/.test(word) || NEGATIVE.has(word))) return false;
  if (!list.every((word) => YES.has(word) || DO.has(word) || FILLER.has(word))) return false;
  const yes = emoji || list.some((word) => YES.has(word));
  const action = list.some((word) => DO.has(word));
  // A bare "do" / "kar" / "entry" alone is not a clear yes.
  if (!yes && !(action && list.some((word) => /^(kar|karo|kardo|krdo|kariye|kijiye|save|add|banao|bana|banado|daal|dal|daalo|dalo|daaldo|daldo|post|submit)$/.test(word)))) return false;
  return true;
}

const NO_WORDS = new Set(["nahi", "nahin", "nhi", "nai", "no", "cancel", "skip", "chhodo", "chodo", "chhod", "chod", "mat", "rehne", "rahne", "ruko", "stop", "leave", "baad", "bad"]);
const NO_FILLER = new Set([
  "karo", "kar", "kardo", "do", "karna", "kijiye", "kariye", "it", "for", "now", "me", "mein", "isko", "ise", "ye", "yeh", "save", "add", "banao", "bana", "chahiye", "rakhna", "ji", "bhai",
  "please", "abhi", "hai", "is", "entry", "rakho", "rakh", "dena", "do", "kare", "karen", "na",
]);

export function isNegativeCancel(text: string): boolean {
  const raw = text.trim();
  if (!raw || raw.length > 60) return false;
  const list = words(raw);
  if (!list.length) return CANCEL_EMOJI.test(raw);
  if (list.some((word) => /\d/.test(word))) return false;
  if (!list.every((word) => NO_WORDS.has(word) || NO_FILLER.has(word))) return false;
  return list.some((word) => NO_WORDS.has(word)) || CANCEL_EMOJI.test(raw);
}
