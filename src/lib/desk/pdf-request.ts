const PDF_WORD = /\bpdf\b|पीडीएफ|पीडीएफ़/i;
const DOC_WORD = /\b(invoice|bill|receipt copy)\b|इनवॉइस|बिल/i;
const ASK_WORD = /\b(bhejo|bhej|bhejiye|bhejdo|bhej do|do|de|dena|dedo|de do|chahiye|chahie|send|dikhao|dikhaiye|please|chahiyen|milega|nikalo)\b|भेज|दो|चाहिए|दीजिए|दिखाओ/i;
const VOUCHER_NO = /\b([A-Za-z]{1,6}[-\/ ]?\d{1,6}(?:[-\/][A-Za-z0-9]{1,6})?|\d{2,6})\b/;

/** "pdf bhejo", "invoice do", "bill bhejo", "SAL-0005 ka pdf": asks for an invoice PDF. Report requests are not included. */
export function isPdfRequest(text: string): boolean {
  const value = text.trim();
  if (/\b(report|summary|outstanding|statement|hisab|hisaab)\b|रिपोर्ट|हिसाब/i.test(value)) return false;
  if (PDF_WORD.test(value)) return ASK_WORD.test(value) || value.split(/\s+/).length <= 4;
  if (DOC_WORD.test(value) && ASK_WORD.test(value)) {
    // "sale bill 5000" style entries have an amount and no request verb aimed at a copy.
    return !/\b(rs|rupaye|rupees)\b|₹/i.test(value);
  }
  return false;
}

/** The invoice number named in the request, if any. */
export function requestedNumber(text: string): string {
  const cleaned = text.replace(/\b(pdf|invoice|bill|bhejo|bhej|do|ka|ki|wala|send|please)\b/gi, " ");
  const m = VOUCHER_NO.exec(cleaned);
  return m ? m[1]!.toUpperCase().replace(/\s+/g, "-") : "";
}
