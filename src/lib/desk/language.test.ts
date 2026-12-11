import assert from "node:assert/strict";
import test from "node:test";

import { detectLanguage, localize } from "./language";
import { isPdfRequest, requestedNumber } from "./pdf-request";

test("detects Hindi, Hinglish and English", () => {
  assert.equal(detectLanguage("मुझे बकाया बताओ"), "hi");
  assert.equal(detectLanguage("पीडीएफ भेजो"), "hi");
  assert.equal(detectLanguage("Gupta Kirana ko 5000 diya"), "hinglish");
  assert.equal(detectLanguage("aaj ka total sale batao"), "hinglish");
  assert.equal(detectLanguage("Ayush Enterprises se 1 lac aaya +18% GST"), "hinglish");
  assert.equal(detectLanguage("pdf bhejo"), "hinglish");
  assert.equal(detectLanguage("please send my sales report"), "en");
  assert.equal(detectLanguage("what is my outstanding"), "en");
  assert.equal(detectLanguage("show me outstanding"), "en");
  assert.equal(detectLanguage("send the invoice pdf"), "en");
});

test("messages without a language clue keep the previous language", () => {
  for (const text of ["ok", "haan", "1180", "outstanding", "hello", ""]) assert.equal(detectLanguage(text), null, text);
});

const saved = "✅ Sale save ho gaya: Gupta Kirana, ₹708, SAL-0005. PDF chahiye to 'pdf bhejo' likhiye.";

test("save confirmation in three languages keeps amounts and numbers", () => {
  assert.equal(localize(saved, "hinglish"), saved);
  assert.equal(localize(saved, "hi"), "✅ Sale सेव हो गया: Gupta Kirana, ₹708, SAL-0005. PDF चाहिए तो 'pdf bhejo' लिखिए।");
  assert.equal(localize(saved, "en"), "✅ Sale saved: Gupta Kirana, ₹708, SAL-0005. For the PDF, write 'pdf bhejo'.");
});

test("previews, questions and reports are translated", () => {
  const preview = "Entry check kar lijiye:\nType: Sale (bikri)\nParty: Test Party (new party, list me jod dunga)\nTotal: ₹1,392.4\n\nSave karne ke liye haan likhiye. Badalna ho to likh dijiye (jaise: receipt hai, purchase hai, date 12-12-2026, cash), ya cancel.";
  const en = localize(preview, "en");
  assert.match(en, /^Please check the entry:/);
  assert.match(en, /Test Party \(new party, I will add it to the list\)/);
  assert.match(en, /Reply yes to save/);
  assert.match(en, /₹1,392.4/);
  const hi = localize(preview, "hi");
  assert.match(hi, /^एंट्री चेक कर लीजिए:/);
  assert.match(hi, /सेव करने के लिए haan लिखिए/);
  const report = "*Outstanding* (01-12-2026 se 31-12-2026)\n\n*Lena hai (customers se):* ₹65,800.00\n• Gupta Kirana — ₹59,000.00  (last entry 05-12-2026)\n\n*Net:* ₹38,600.00 (lena hai)\n\n_Sirf aapke khud ke books. Excel aur PDF saath me hai._";
  const reportEn = localize(report, "en");
  assert.match(reportEn, /\(01-12-2026 to 31-12-2026\)/);
  assert.match(reportEn, /To receive \(from customers\)/);
  assert.match(reportEn, /Only your own books/);
  assert.match(reportEn, /₹65,800.00/);
  const reportHi = localize(report, "hi");
  assert.match(reportHi, /लेना है \(customers से\)/);
  assert.match(reportHi, /सिर्फ़ आपकी अपनी बुक्स/);
  assert.equal(localize("Party ka naam kya hai?", "en"), "What is the party name?");
  assert.equal(localize("Party ka naam kya hai?", "hi"), "पार्टी का नाम क्या है?");
});

test("recognises PDF requests but not entries or reports", () => {
  for (const text of ["pdf bhejo", "invoice do", "bill bhejo", "SAL-0005 ka pdf", "send the invoice pdf", "pdf", "पीडीएफ भेजो", "please send pdf"]) assert.equal(isPdfRequest(text), true, text);
  for (const text of ["sale to Test Party rs 1180 18%", "sales report pdf", "outstanding pdf bhejo", "haan", "purchase from Sharma"]) assert.equal(isPdfRequest(text), false, text);
  assert.equal(requestedNumber("SAL-0005 ka pdf"), "SAL-0005");
  assert.equal(requestedNumber("pdf bhejo"), "");
  assert.equal(requestedNumber("invoice 12 do"), "12");
});

test("payment and GSTIN messages are translated without breaking names", () => {
  const pay = "✅ Payment save ho gaya: ₹5000 Sharma Steel ko (cash), 11-12-2026. No. PAY-0003";
  assert.equal(localize(pay, "en"), "✅ Payment saved: ₹5000 to Sharma Steel (cash), 11-12-2026. No. PAY-0003");
  assert.equal(localize(pay, "hi"), "✅ Payment सेव हो गया: ₹5000 Sharma Steel को (cash), 11-12-2026. No. PAY-0003");
  const ask = "Receipt kis party se hua? Poora message dobara bhejiye, jaise: receipt 3000 from Ramesh Traders upi";
  assert.equal(localize(ask, "en"), "Receipt - which party was it received from? Please send the full message again, e.g. receipt 3000 from Ramesh Traders upi");
  const gstin = "Yeh GSTIN Gupta Traders par pehle se hai. Update existing, Create new, ya Cancel?";
  assert.equal(localize(gstin, "en"), "Yeh GSTIN is already used by Gupta Traders. Update existing, Create new, or cancel?");
  assert.equal(localize("Namaste! jaise: Ayush Enterprises se 1 lac aaya +18% GST", "en"), "Namaste! jaise: Ayush Enterprises se 1 lac aaya +18% GST");
});
