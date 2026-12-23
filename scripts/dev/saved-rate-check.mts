/**
 * The reported chat: Glass (box, Rs 1000) and Dairy (pcs, Rs 80) are already saved, then
 * sold. The bot must price the sale from those saved rates instead of asking for an amount.
 */
const dbUrl = process.env.DATABASE_URL ?? "";
if (!/test|eval|dedupe|scratch/.test(dbUrl)) {
  throw new Error("Refusing to run: DATABASE_URL must point at a scratch database.");
}

const { prisma } = await import("../../src/lib/db");
const { collectReplies } = await import("../../src/server/bot-reply");
const { handleCustomerText } = await import("../../src/server/customer-flow");

const stamp = Date.now() + "-" + Math.random().toString(36).slice(2, 8);
const ws = await prisma.workspace.create({ data: { name: "Rate " + stamp, slug: "rate-" + stamp } as never });
const client = await prisma.client.create({
  data: { workspaceId: ws.id, name: "Test Co", phone: "9197" + Math.floor(Math.random() * 10000000) } as never,
});

for (const item of [
  { name: "Glass", unit: "box", hsn: "6089", rate: "1000", qty: "100" },
  { name: "Dairy", unit: "pcs", hsn: "4567", rate: "80", qty: "100" },
]) {
  await prisma.stockItem.create({
    data: {
      workspaceId: ws.id,
      clientId: client.id,
      name: item.name,
      unit: item.unit,
      hsn: item.hsn,
      gstRate: "18",
      openingStock: item.qty,
      salePrice: item.rate,
      purchasePrice: item.rate,
      aliases: [],
    } as never,
  });
}

// A bill that names two saved products must price both and total them, without asking.
const twoLine = await prisma.intake.create({
  data: {
    workspaceId: ws.id,
    clientId: client.id,
    raw: "50 dairy aur 20 box glass becha",
    parsed: {
      ...(await import("../../src/lib/desk/nlu")).emptyEntryDraft("50 dairy aur 20 box glass becha"),
      kind: "sale",
      party: "Ramesh",
      amount: null,
      asking: "mode",
      items: [
        { name: "Dairy", qty: 50, unit: "pcs", rate: null, gstRate: null, amount: null },
        { name: "Glass", qty: 20, unit: "box", rate: null, gstRate: null, amount: null },
      ],
    } as never,
    status: "ASKING",
    missingField: "mode",
    expiresAt: new Date(Date.now() + 3600_000),
  } as never,
});
const multi = await collectReplies(() => handleCustomerText(ws.id, client.id, "cash", "wamid-" + stamp + "-multi"));
const multiDraft = await prisma.intake.findUnique({ where: { id: twoLine.id }, select: { parsed: true } });
const multiParsed = (multiDraft?.parsed ?? {}) as Record<string, unknown>;
console.log("--- two saved products in one bill ---");
for (const r of multi.replies) console.log(r.text + "\n");
const multiOk = multiParsed.amount === 24000;
console.log((multiOk ? "PASS" : "FAIL") + "  both lines priced and summed (expected 24000, got " + String(multiParsed.amount) + ")");
console.log("lines: " + JSON.stringify(multiParsed.items));
await prisma.intake.update({ where: { id: twoLine.id }, data: { status: "CANCELLED" } });

const message = process.argv[2] ?? "50 dairy seller ko sell kar diya";
const { replies } = await collectReplies(() => handleCustomerText(ws.id, client.id, message, "wamid-" + stamp));
const all = replies.map((r) => r.text).join("\n");

console.log("saved: Glass box Rs 1000 | Dairy pcs Rs 80");
console.log("message: " + message);
console.log("--- bot replies ---");
for (const r of replies) console.log(r.text + "\n");

const draft = await prisma.intake.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" } });
const parsed = (draft?.parsed ?? {}) as Record<string, unknown>;
const askedAmount = /kitne ki hui|Amount kitna hai|rate kitna hai/i.test(all);
console.log("-------------------");
console.log((askedAmount ? "FAIL" : "PASS") + "  priced from saved rates instead of asking");
console.log("draft: amount=" + String(parsed.amount) + " items=" + JSON.stringify(parsed.items) + " asking=" + String(parsed.asking));

await prisma.$disconnect();
process.exit(askedAmount || !multiOk ? 1 : 0);
