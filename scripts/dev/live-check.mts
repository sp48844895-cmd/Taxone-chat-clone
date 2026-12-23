
import { prisma } from "@/lib/db";
import { collectReplies } from "@/server/bot-reply";
import { handleCustomerText } from "@/server/customer-flow";

const ws = await prisma.workspace.create({ data: { name: "Live Test", slug: "live-test-" + Date.now() } as never });
const convos: [string, string[]][] = [
  ["live-1", ["ak naya stock add karna hai mere ko", "bottles", "haan"]],
  ["live-2", ["ak naya stock add karna hai mere ko", "bottle", "bottle mere item ka nam hai"]],
  ["live-3", ["ak naya stock add karna hai mere ko", "water bottle 20 rs 50 pcs", "rate 25 rs aur 50 stock hai", "naam plastic bottle kar do"]],
  ["live-4", ["bhai kya haal hai"]],
  ["live-5", ["Ramesh se 5000 cash mila", "haan"]],
  ["live-6", ["ak naya stock add karna hai mere ko", "nam"]],
];
for (const [label, msgs] of convos) {
  const client = await prisma.client.create({ data: { workspaceId: ws.id, name: label, phone: "9199" + Math.floor(Math.random() * 1e8) } as never });
  console.log("=== " + label);
  for (const m of msgs) {
    const before = new Date();
    const { replies } = await collectReplies(() => handleCustomerText(ws.id, client.id, m));
    console.log("USER: " + m);
    for (const r of replies) console.log("BOT: " + r.text.replace(/\n/g, " | "));
    const intake = await prisma.intake.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" } });
    const spec = (intake?.parsed as { action?: { spec?: Record<string, unknown> } } | null)?.action?.spec;
    if (spec) console.log("STOCK DRAFT: " + JSON.stringify({ name: spec.name, unit: spec.unit, rate: spec.salePrice, opening: spec.opening, status: intake?.status }));
    else if (intake) console.log("DRAFT: " + JSON.stringify(intake.parsed).slice(0, 200) + " status=" + intake.status);
    const items = await prisma.stockItem.findMany({ where: { clientId: client.id }, select: { name: true, unit: true } });
    if (items.length) console.log("SAVED ITEMS: " + JSON.stringify(items));
    void before;
  }
}
await prisma.$disconnect();

