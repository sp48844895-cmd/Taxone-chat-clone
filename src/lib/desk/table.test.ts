import assert from "node:assert/strict";
import test from "node:test";

import { alignedBlock, clip } from "./table";

test("columns line up inside a monospace block", () => {
  const out = alignedBlock(
    [
      ["Dairy", "50 pcs", "₹4,000"],
      ["Glass", "20 box", "₹20,000"],
    ],
    ["left", "left", "right"],
  );
  const [, first, second] = out.split("\n");
  assert.ok(out.startsWith("```\n") && out.endsWith("\n```"), "must be a monospace block");
  assert.equal(first!.indexOf("50 pcs"), second!.indexOf("20 box"), "second column starts at the same place");
  assert.ok(first!.endsWith("₹4,000") && second!.endsWith("₹20,000"), "money column is right aligned");
});

test("a block too wide for a phone falls back to plain lines", () => {
  const out = alignedBlock([["A very long product name indeed", "100 boxes", "₹12,34,567"]]);
  assert.equal(out.includes("```"), false, "no block when it would wrap");
  assert.ok(out.includes("A very long product name indeed"));
});

test("empty cells pad instead of breaking the shape", () => {
  const out = alignedBlock([["Chair", "", "₹500"], ["Table", "2 pcs", "₹900"]], ["left", "left", "right"]);
  assert.equal(out.split("\n").length, 4, "fence, two rows, fence");
});

test("no rows gives nothing to render", () => {
  assert.equal(alignedBlock([]), "");
});

test("clip shortens only what is too long", () => {
  assert.equal(clip("Chair", 10), "Chair");
  assert.equal(clip("Cement Bag Extra Large", 10), "Cement Ba…");
  assert.equal(clip("  padded  ", 10), "padded");
});
