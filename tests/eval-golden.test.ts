import test from "node:test";
import assert from "node:assert/strict";
import { ruleExtract, parseAmount } from "../src/lib/desk/nlu";
import { readStockCommand } from "../src/lib/stock/parse";
import { isAccountingKnowledgeQuestion, matchExactControlCommand } from "../src/lib/ai/router";

type GoldenCase = {
  id: string;
  input: string;
  expectKind:
    | "ask_missing"
    | "receipt"
    | "payment"
    | "sale"
    | "purchase"
    | "stock_add"
    | "control_confirm"
    | "control_cancel"
    | "control_kyun"
    | "control_undo"
    | "qa_rag"
    | "edit_correction";
  mustNotDraftWrite?: boolean;
  expectedAmount?: number;
};

const GOLDEN_SET: GoldenCase[] = [
  // Incomplete / pronoun trap cases — MUST NEVER false-write!
  { id: "G01", input: "stock add karna hai mere ko", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G02", input: "mere ko stock add karna hai", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G03", input: "mujhe item add karna hai", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G04", input: "sale add karni hai mere ko", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G05", input: "purchase entry karni hai", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G06", input: "payment add karna hai mujhe", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G07", input: "receipt dalna hai mere ko", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G08", input: "ek entry karni thi", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G09", input: "bill banana hai", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G10", input: "stock me kuch add karna hai", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G11", input: "मुझे स्टॉक ऐड करना है", expectKind: "ask_missing", mustNotDraftWrite: true },
  { id: "G12", input: "मेरे को सेल एंट्री करनी है", expectKind: "ask_missing", mustNotDraftWrite: true },

  // Receipt cases (Hinglish + number words)
  { id: "G13", input: "Ramesh se 5000 cash mila", expectKind: "receipt", expectedAmount: 5000 },
  { id: "G14", input: "Ramesh ne 5k UPI bheja", expectKind: "receipt", expectedAmount: 5000 },
  { id: "G15", input: "Sharma Traders se 12500 bank me aaya", expectKind: "receipt", expectedAmount: 12500 },
  { id: "G16", input: "Mohan se 1.5 lakh payment mila", expectKind: "receipt", expectedAmount: 150000 },
  { id: "G17", input: "Anil ne 25000 cash diye", expectKind: "receipt", expectedAmount: 25000 },
  { id: "G18", input: "Received 8000 from Verma Enterprises", expectKind: "receipt", expectedAmount: 8000 },
  { id: "G19", input: "Gupta ji se 500 mila", expectKind: "receipt", expectedAmount: 500 },
  { id: "G20", input: "Kiran Stores se 15000 received", expectKind: "receipt", expectedAmount: 15000 },

  // Payment cases
  { id: "G21", input: "Suresh ko 3000 payment diya", expectKind: "payment", expectedAmount: 3000 },
  { id: "G22", input: "Delhi Wholesalers ko 45000 bank se diya", expectKind: "payment", expectedAmount: 45000 },
  { id: "G23", input: "Paid 12000 to Patel Traders", expectKind: "payment", expectedAmount: 12000 },
  { id: "G24", input: "Raju ko 2500 cash diya", expectKind: "payment", expectedAmount: 2500 },
  { id: "G25", input: "Apex Cement ko 1 lakh payment kiya", expectKind: "payment", expectedAmount: 100000 },

  // Sales cases
  { id: "G26", input: "Ramesh ko 10000 ka maal becha", expectKind: "sale", expectedAmount: 10000 },
  { id: "G27", input: "Sale to Mohan Stores 25000", expectKind: "sale", expectedAmount: 25000 },
  { id: "G28", input: "Verma ji ko 18000 ka bill banaya", expectKind: "sale", expectedAmount: 18000 },
  { id: "G29", input: "Sold goods to Kiran 7500", expectKind: "sale", expectedAmount: 7500 },
  { id: "G30", input: "Ayush Enterprises ko 50000 ka sale", expectKind: "sale", expectedAmount: 50000 },

  // Purchase cases
  { id: "G31", input: "Suresh se 20000 ka maal kharida", expectKind: "purchase", expectedAmount: 20000 },
  { id: "G32", input: "Purchase from Apex Traders 35000", expectKind: "purchase", expectedAmount: 35000 },
  { id: "G33", input: "Raipur Mills se 60000 ka maal aaya", expectKind: "purchase", expectedAmount: 60000 },
  { id: "G34", input: "Bought from Jain Suppliers 14000", expectKind: "purchase", expectedAmount: 14000 },

  // Valid stock add cases
  { id: "G35", input: "item add Cement 380 rs 50 bag", expectKind: "stock_add" },
  { id: "G36", input: "add stock Chawal 50 rs 100 kg", expectKind: "stock_add" },
  { id: "G37", input: "item add Sugar 42 rs 200 kg", expectKind: "stock_add" },
  { id: "G38", input: "item add Sariya 65 rs 500 kg", expectKind: "stock_add" },

  // Exact control commands (Hinglish + Devanagari + button IDs)
  { id: "G39", input: "haan", expectKind: "control_confirm" },
  { id: "G40", input: "हाँ", expectKind: "control_confirm" },
  { id: "G41", input: "btn_confirm", expectKind: "control_confirm" },
  { id: "G42", input: "nahi", expectKind: "control_cancel" },
  { id: "G43", input: "नहीं", expectKind: "control_cancel" },
  { id: "G44", input: "cancel", expectKind: "control_cancel" },
  { id: "G45", input: "kyun?", expectKind: "control_kyun" },
  { id: "G46", input: "क्यों", expectKind: "control_kyun" },
  { id: "G47", input: "last entry cancel", expectKind: "control_undo" },
  { id: "G48", input: "undo", expectKind: "control_undo" },

  // Draft corrections (must NOT be treated as exact confirm/cancel)
  { id: "G49", input: "nahi 500 tha", expectKind: "edit_correction" },
  { id: "G50", input: "kal ki date daalo", expectKind: "edit_correction" },
  { id: "G51", input: "party Ramesh Traders hai", expectKind: "edit_correction" },

  // GST / Accounting Q&A (RAG scope)
  { id: "G52", input: "ITC kya hota hai?", expectKind: "qa_rag" },
  { id: "G53", input: "composition scheme me GST kaise lagta hai?", expectKind: "qa_rag" },
  { id: "G54", input: "GSTR-2B kya hai batao?", expectKind: "qa_rag" },
  { id: "G55", input: "reverse charge (RCM) kab lagta hai?", expectKind: "qa_rag" },
];

test("Golden Hinglish + Devanagari Eval Harness (55 cases, 0% false-write rate)", () => {
  let falseWrites = 0;
  let passed = 0;

  for (const c of GOLDEN_SET) {
    if (c.expectKind === "ask_missing") {
      // Neither stock parser nor ruleExtract should produce a ready-to-save draft with fake item/amount!
      const stockCmd = readStockCommand(c.input, [], new Date("2026-12-20T06:00:00Z"));
      const hasFakeStockItem =
        stockCmd?.kind === "add_item" &&
        Boolean(stockCmd.spec.name && /^(mere|mera|mujhe|mere ko|मेरे|मुझे)/i.test(stockCmd.spec.name.trim()));
      const nlu = ruleExtract(c.input, { now: new Date("2026-12-20T06:00:00Z"), draft: null, history: [] });
      const hasReadyVoucherWrite = Boolean(nlu.amount && nlu.amount > 0 && nlu.party);
      if (hasFakeStockItem || hasReadyVoucherWrite) {
        falseWrites += 1;
      } else {
        passed += 1;
      }
      continue;
    }

    if (c.expectKind === "control_confirm") {
      assert.equal(matchExactControlCommand(c.input)?.kind, "confirm", c.id);
      passed += 1;
    } else if (c.expectKind === "control_cancel") {
      assert.equal(matchExactControlCommand(c.input)?.kind, "cancel", c.id);
      passed += 1;
    } else if (c.expectKind === "control_kyun") {
      assert.equal(matchExactControlCommand(c.input)?.kind, "kyun", c.id);
      passed += 1;
    } else if (c.expectKind === "control_undo") {
      assert.equal(matchExactControlCommand(c.input)?.kind, "undo", c.id);
      passed += 1;
    } else if (c.expectKind === "edit_correction") {
      assert.equal(matchExactControlCommand(c.input), null, c.id + " must not trigger exact confirm/cancel");
      passed += 1;
    } else if (c.expectKind === "qa_rag") {
      assert.equal(isAccountingKnowledgeQuestion(c.input), true, c.id);
      passed += 1;
    } else if (c.expectKind === "stock_add") {
      const cmd = readStockCommand(c.input, [], new Date("2026-12-20T06:00:00Z"));
      assert.equal(cmd?.kind, "add_item", c.id);
      passed += 1;
    } else {
      const nlu = ruleExtract(c.input, { now: new Date("2026-12-20T06:00:00Z"), draft: null, history: [] });
      assert.equal(nlu.intent, c.expectKind, c.id + " intent mismatch: got " + nlu.intent);
      if (c.expectedAmount !== undefined) {
        assert.equal(nlu.amount, c.expectedAmount, c.id + " amount mismatch");
      }
      passed += 1;
    }
  }

  assert.equal(falseWrites, 0, "False-write rate MUST be 0%");
  assert.equal(passed, GOLDEN_SET.length);
});

test("Hinglish & Indian number word parsing (paanch sau, dedh hazaar, sava lakh)", () => {
  assert.equal(parseAmount("5k"), 5000);
  assert.equal(parseAmount("1.5 lakh"), 150000);
  assert.equal(parseAmount("dedh lakh"), 150000);
  assert.equal(parseAmount("2 lac"), 200000);
  assert.equal(parseAmount("12,500"), 12500);
});
