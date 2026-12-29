import "server-only";

import { prisma } from "@/lib/db";
import { isStopMessage } from "@/lib/collections/ageing";
import { parseJoinCommand } from "@/lib/intents/team-commands";
import { normalizePhone } from "@/lib/phone";
import type { InboundMessage } from "@/lib/whatsapp/parse";
import { resolveWhatsappWorkspace, storeInbound } from "@/server/chat";
import { notifyDisabledCustomer } from "@/server/customers";
import { handleReminderStop } from "@/server/collections";
import { handleJoinMessage } from "@/server/team-link";

/** Works out which company an inbound WhatsApp message belongs to and hands it on. */
export async function routeInbound(message: InboundMessage): Promise<void> {
  const phone = normalizePhone(message.from);
  if (!phone) {
    return;
  }
  const customer = await prisma.workspace.findUnique({ where: { customerPhone: phone } });
  if (customer) {
    if (customer.disabledAt) {
      await notifyDisabledCustomer(customer.id, phone);
      return;
    }
    await storeInbound(customer.id, message);
    return;
  }
  const member = await prisma.whatsAppMember.findFirst({
    where: { phone },
    include: { workspace: true },
  });
  if (member?.workspace) {
    if (member.workspace.disabledAt) {
      await notifyDisabledCustomer(member.workspace.id, phone);
      return;
    }
    await storeInbound(member.workspace.id, message);
    return;
  }
  // A number nobody knows that says STOP after getting a payment reminder.
  if (message.content.kind === "text" && isStopMessage(message.content.body) && (await handleReminderStop(phone))) {
    return;
  }
  // A number nobody knows yet may be a team member redeeming a join code.
  if (message.content.kind === "text") {
    const code = parseJoinCommand(message.content.body);
    if (code && (await handleJoinMessage(phone, code, message.profileName))) {
      return;
    }
  }
  const home = await resolveWhatsappWorkspace();
  await storeInbound(home.id, message);
}
