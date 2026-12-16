import assert from "node:assert/strict";
import { test } from "node:test";

import { itemsInText, matchItem, nameScore, unitOf } from "./match";
import { applySpecEdit, readItemSpec, readSpecEdit, readStockCommand } from "./parse";
import { lowText, movementSummary, movers, reportText, stockValue, type StockRow } from "./report";

// 15 Dec 2026, 12:00 IST
const now = new Date("2026-12-15T06:30:00Z");
const items = [
  { id: "1", name: "Maggi", aliases: ["maggie"], unit: "pcs" },
  { id: "2", name: "Parle G Biscuit", aliases: [], unit: "pcs" },
  { id: "3", name: "Tata Salt", aliases: [], unit: "kg" },
  { id: "4", name: "Cement", aliases: [], unit: "bag" },
];
const read = (text: string) => readStockCommand(text, items, now);

test("units", () => {
  assert.equal(unitOf("Pieces"), "pcs");
  assert.equal(unitOf("KG"), "kg");
  assert.equal(unitOf("bori"), "bag");
  assert.equal(unitOf("maggi"), "");
});

test("item add reads price, stock, unit and extras", () => {
  const add = read("item add Maggi 12 rs 100 pcs");
  assert.deepEqual(add && add.kind === "add_item" && [add.spec.name, add.spec.salePrice, add.spec.opening, add.spec.unit], ["Maggi", 12, 100, "pcs"]);
  const full = readItemSpec("Tata Salt 28 rs 50 kg purchase 24 low 10 hsn 2501 gst 5");
  assert.deepEqual(full && [full.name, full.salePrice, full.opening, full.unit, full.purchasePrice, full.lowStock, full.hsn, full.gstRate], ["Tata Salt", 28, 50, "kg", 24, 10, "2501", 5]);
  const pack = readItemSpec("Surf Excel 1kg 120");
  assert.equal(pack?.name, "Surf Excel 1kg");
  assert.equal(pack?.salePrice, 120);
});

test("stock questions and reports", () => {
  assert.deepEqual(read("stock Maggi"), { kind: "show", name: "Maggi" });
  assert.equal(read("maggi ka stock")?.kind, "show");
  assert.equal(read("maggi kitna bacha")?.kind, "show");
  assert.equal(read("stock list")?.kind, "list");
  assert.equal(read("low stock")?.kind, "low");
  assert.equal(read("stock value")?.kind, "value");
  const report = read("stock report");
  assert.ok(report?.kind === "report" && report.range.from === "2026-12-01");
  assert.equal(read("undo stock")?.kind, "undo");
});

test("manual in, out and adjust", () => {
  assert.deepEqual(read("50 Maggi aaya"), { kind: "move", dir: "IN", name: "Maggi", qty: 50, unit: "", rate: null, reason: "" });
  assert.equal((read("Maggi 50 aaya") as { qty: number }).qty, 50);
  const damaged = read("5 maggie kharab");
  assert.ok(damaged?.kind === "move" && damaged.dir === "OUT" && damaged.name === "Maggi" && damaged.reason === "Damaged");
  const explicit = read("stock in Parle G 20 @ 8");
  assert.ok(explicit?.kind === "move" && explicit.qty === 20 && explicit.rate === 8);
  assert.deepEqual(read("stock adjust Maggi 40"), { kind: "adjust", name: "Maggi", qty: 40, reason: "Physical count" });
});

test("item settings", () => {
  assert.deepEqual(read("item rate Maggi 14"), { kind: "set", name: "Maggi", field: "salePrice", value: 14 });
  assert.deepEqual(read("item purchase rate Maggi 10"), { kind: "set", name: "Maggi", field: "purchasePrice", value: 10 });
  assert.deepEqual(read("item low Maggi 20"), { kind: "set", name: "Maggi", field: "lowStock", value: 20 });
  assert.deepEqual(read("item delete Maggi"), { kind: "delete_item", name: "Maggi" });
});

test("sale, purchase and money messages are left for the rest of the bot", () => {
  for (const text of ["Ramesh ko 5000 sale", "rent 5000 diya", "petrol 500", "salary aayi 20000", "hi", "sales report", "10 bori cement aaya Ramesh se 3500", "Ramesh ko 10 maggi becha 120", "undo", "help"]) {
    assert.equal(read(text), null, text);
  }
});

test("matching invoice lines to items", () => {
  assert.equal(nameScore("Maggi", "maggi"), 1);
  // Only the same name (or an alias) is a match; a similar name is offered as a choice, not swapped in.
  const parle = matchItem("Parle-G biscuits 100g", items);
  assert.ok(parle.kind === "ambiguous" && parle.items[0]!.id === "2");
  const typo = matchItem("Magi", items);
  assert.equal(typo.kind, "ambiguous");
  const alias = matchItem("maggie", items);
  assert.ok(alias.kind === "match" && alias.item.id === "1");
  assert.equal(matchItem("Surf Excel", items).kind, "none");
  const found = itemsInText("sale Ramesh 10 maggi @12 aur 2 kg tata salt 600", items);
  assert.deepEqual(found.map((row) => [row.item.id, row.qty, row.rate]), [["1", 10, 12], ["3", 2, null]]);
  assert.deepEqual(itemsInText("Ramesh ko maggi 10 pcs becha 120", items).map((row) => row.qty), [10]);
  assert.deepEqual(itemsInText("sale ramesh 5000", items), []);
});

function row(id: string, name: string, current: number, purchasePrice: number, lowStock = 0): StockRow {
  return { id, name, unit: "pcs", packUnit: "", packSize: 0, ratePer: "unit", hsn: "", gstRate: 0, sku: "", category: "", aliases: [], purchasePrice, salePrice: purchasePrice * 1.2, openingStock: 0, lowStock, current, value: Math.max(current, 0) * purchasePrice, low: lowStock > 0 && current <= lowStock };
}

test("stock value, low stock and movement report", () => {
  const rows = [row("1", "Maggi", 90, 10, 20), row("2", "Salt", 5, 20, 10), row("3", "Soap", 0, 30)];
  const totals = stockValue(rows);
  assert.equal(totals.value, 1000);
  assert.equal(totals.low, 1);
  assert.equal(totals.out, 1);
  assert.match(lowText(rows), /Salt: 5 pcs/);
  const moves = [
    { itemId: "1", type: "PURCHASE" as const, qty: 100, rate: 10, date: "2026-11-20" },
    { itemId: "1", type: "SALE" as const, qty: -10, rate: 12, date: "2026-12-05" },
    { itemId: "2", type: "IN" as const, qty: 5, rate: 20, date: "2026-12-02" },
  ];
  const summary = movementSummary(rows, moves, "2026-12-01", "2026-12-31");
  const maggi = summary.find((item) => item.itemId === "1")!;
  assert.deepEqual([maggi.opening, maggi.sold, maggi.closing, maggi.soldValue], [100, 10, 90, 120]);
  const { fast, slow } = movers(summary);
  assert.equal(fast[0]?.name, "Maggi");
  assert.ok(slow.some((item) => item.name === "Salt"));
  assert.match(reportText({ from: "2026-12-01", to: "2026-12-31", label: "December 2026" }, summary), /Maggi: -10 bikri → 90 pcs/);
});

test("natural add / make item wording, any word order", () => {
  const cases: [string, string, number | null, number | null, string][] = [
    ["Stock item add karo Item Cement", "Cement", null, null, "pcs"],
    ["Item add karo cement 250 1200", "cement", 250, 1200, "pcs"],
    ["item bana do cement", "cement", null, null, "pcs"],
    ["naya item Cement banao", "Cement", null, null, "pcs"],
    ["cement item add kar do", "cement", null, null, "pcs"],
    ["stock me cement daal do 1200 bag", "cement", null, 1200, "bag"],
    ["create item cement rate 250", "cement", 250, null, "pcs"],
    ["item banana hai cement", "cement", null, null, "pcs"],
    ["cement ka naya item banao", "cement", null, null, "pcs"],
    ["mujhe ek naya item banana hai cement", "cement", null, null, "pcs"],
    ["please item add kar do Surf Excel", "Surf Excel", null, null, "pcs"],
    ["item jod do Tata Tea 150 30 pkt", "Tata Tea", 150, 30, "pkt"],
    ["Cement item banao 350 per bag 100 bag", "Cement", 350, 100, "bag"],
    ["item add karo new balance shoes 5000", "new balance shoes", 5000, null, "pcs"],
    ["item add kardo cement", "cement", null, null, "pcs"],
  ];
  for (const [text, name, sale, opening, unit] of cases) {
    const command = read(text);
    assert.ok(command?.kind === "add_item", text + " should add an item, got " + JSON.stringify(command));
    assert.deepEqual([command.spec.name, command.spec.salePrice, command.spec.opening, command.spec.unit], [name, sale, opening, unit], text);
  }
  for (const text of ["item add karo", "naya item add karna hai"]) {
    const command = read(text);
    assert.ok(command?.kind === "add_item" && command.spec.name === "", text);
  }
});

test("corrections to a waiting item draft", () => {
  assert.deepEqual(readSpecEdit("naam Cement"), { name: "Cement" });
  assert.deepEqual(readSpecEdit("name Cement"), { name: "Cement" });
  assert.deepEqual(readSpecEdit("Karo cement nahi Cement hai wo"), { name: "Cement" });
  assert.deepEqual(readSpecEdit("Cement hai naam"), { name: "Cement" });
  assert.deepEqual(readSpecEdit("rate 260"), { salePrice: 260 });
  assert.deepEqual(readSpecEdit("stock 1000"), { opening: 1000 });
  assert.deepEqual(readSpecEdit("unit bag"), { unit: "bag" });
  assert.deepEqual(readSpecEdit("purchase rate 200"), { purchasePrice: 200 });
  assert.equal(readSpecEdit("haan"), null);
  assert.equal(readSpecEdit("petrol 500"), null);
  assert.deepEqual(applySpecEdit({ name: "Karo Cement", unit: "pcs", salePrice: 250, purchasePrice: null, opening: 1200, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] }, { name: "Cement" }).name, "Cement");
});

test("stock in of an existing item is not a new item", () => {
  assert.equal(read("stock add Maggi 50")?.kind, "move");
  assert.equal(read("stock in Parle G 20 @ 8")?.kind, "move");
  assert.equal(read("stock Maggi")?.kind, "show");
});
