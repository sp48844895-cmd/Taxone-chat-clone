import { receiveWhatsappWebhook, verifyWhatsappWebhook } from "@/server/whatsapp-webhook";

export async function GET(request: Request) {
  return verifyWhatsappWebhook(request);
}

export async function POST(request: Request) {
  return receiveWhatsappWebhook(request);
}
