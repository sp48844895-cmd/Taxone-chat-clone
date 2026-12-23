/**
 * Reproduces the reported chat: Chair is saved with HSN 6091, then sold. The bot must not
 * ask for the HSN again. Run against a scratch database only.
 */
const dbUrl = process.env.DATABASE_URL ?? "";
if (!/test|eval|dedupe|scratch/.test(dbUrl)) {
  throw new Error("Refusing to run: DATABASE_URL must point at a scratch database.");
}

const { prisma } = await import("../../src/lib/db");
const { collectReplies } = await import("../../src/server/bot-reply");
const { handleCustomerText } = await import("../../src/server/customer-flow");

const stamp = Date.now() + "-" + Math.random().toString(36).slice(2, 8);
const ws = await prisma.workspace.create({ data: { name: "Hsn " + stamp, slug: "hsn-" + stamp } as never });
const client = await prisma.client.create({
  data: { workspaceId: ws.id, name: "Test Co", phone: "9198" + Math.floor(Math.random() * 10000000) } as never,
});

// The item the user already created, exactly as the transcript had it.
await prisma.stockItem.create({
  data: {
    workspaceId: ws.id,
    clientId: client.id,
    name: "Chair",
    unit: "pcs",
    hsn: "6091",
    gstRate: "18",
    openingStock: "50",
    salePrice: "300",
    purchasePrice: "300",
    aliases: [],
  } as never,
});

const message = process.argv[2] ?? "chair 50 pcs sell kar diya party dream furniture gst 18 percent rate 350 per pcs";
const { replies } = await collectReplies(() => handleCustomerText(ws.id, client.id, message, "wamid-" + stamp));

// The transcript's follow-up: the user pushes back instead of answering. The bot must not
// paste the same block twice.
const followUp = await collectReplies(() => handleCustomerText(ws.id, client.id, "tumko to pata hai na", "wamid-" + stamp + "-2"));
replies.push(...followUp.replies);
const all = replies.map((r) => r.text).join("\n---\n");

const askedHsn = /HSN code kya hai|HSN code for this product/i.test(all);
const repeated = replies.some((r) => {
  const firstLine = r.text.split("\n")[0]!.trim();
  return firstLine.length > 15 && r.text.indexOf(firstLine) !== r.text.lastIndexOf(firstLine);
});

console.log("message: " + message);
console.log("--- bot replies ---");
for (const r of replies) console.log(r.text + "\n");
console.log("-------------------");
console.log((askedHsn ? "FAIL" : "PASS") + "  did not re-ask HSN for a saved item");
console.log((repeated ? "FAIL" : "PASS") + "  no question repeated inside one message");

const draft = await prisma.intake.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" } });
const parsed = (draft?.parsed ?? {}) as Record<string, unknown>;
console.log("draft: hsn=" + String(parsed.hsn) + " hsnConfirmed=" + String(parsed.hsnConfirmed) + " gstRate=" + String(parsed.gstRate) + " asking=" + String(parsed.asking));

await prisma.$disconnect();
process.exit(askedHsn || repeated ? 1 : 0);
