import assert from "node:assert/strict";
import test from "node:test";

import { bankConfidence, postingKey, registerConfidence, shouldAutoPost, stateFromGstin } from "./posting";

test("dedupe keys ignore case and spacing but change when the amount changes", () => {
  const first = postingKey(["INV-1", "2026-10-04", " BluePeak ", "118000.00"]);
  const second = postingKey(["inv-1", "2026-10-04", "bluepeak", "118000.00"]);
  const different = postingKey(["INV-1", "2026-10-04", "BluePeak", "100.00"]);
  assert.equal(first, second);
  assert.notEqual(first, different);
});

test("GSTIN prefix 27 is Maharashtra and auto-post holds low confidence", () => {
  assert.equal(stateFromGstin("27aabcm1234r1zv"), "Maharashtra");
  assert.equal(stateFromGstin(""), "");
  assert.equal(shouldAutoPost("AUTO", 0.86, 0.8), true);
  assert.equal(shouldAutoPost("AUTO", 0.7, 0.8), false);
  assert.equal(shouldAutoPost("REVIEW", 0.99, 0.8), false);
  assert.equal(bankConfidence("LEARNED", "Sales"), 0.96);
  assert.equal(bankConfidence("MOCK_AI", "Suspense"), 0.35);
  assert.equal(registerConfidence([{ field: "invoiceNo", source: "MOCK_AI" }], { party: "BluePeak", invoiceDate: "2026-10-04", total: "118000.00", taxable: "100000.00", gstin: "" }, "SALES"), 0.7);
  assert.equal(registerConfidence([{ field: "party", source: "KEYWORD" }], { party: "Kapoor Textiles", invoiceDate: "2026-10-09", total: "59000.00", taxable: "50000.00", gstin: "09AAPCS2211L1Z8" }, "PURCHASE"), 0.88);
});
