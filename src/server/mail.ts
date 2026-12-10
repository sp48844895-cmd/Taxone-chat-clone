import "server-only";

import net from "node:net";
import tls from "node:tls";

import { prisma } from "@/lib/db";

export async function sendMail(workspaceId: string, to: string, subject: string, body: string) {
  await prisma.outboxMail.create({ data: { workspaceId, toAddress: to, subject, body } });
  const resend = process.env.RESEND_API_KEY?.trim();
  if (resend) {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${resend}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.MAIL_FROM || "Practiq <onboarding@resend.dev>", to, subject, text: body }),
    });
    return;
  }
  const host = process.env.SMTP_HOST?.trim();
  if (host) {
    await sendSmtp({
      host,
      port: Number(process.env.SMTP_PORT || "587"),
      user: process.env.SMTP_USER?.trim() || "",
      pass: process.env.SMTP_PASS || "",
      from: process.env.MAIL_FROM || process.env.SMTP_USER || "practiq@localhost",
      to,
      subject,
      body,
    });
  }
}

function sendSmtp(input: { host: string; port: number; user: string; pass: string; from: string; to: string; subject: string; body: string }) {
  const secure = input.port === 465;
  return new Promise<void>((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host: input.host, port: input.port }, () => speak(socket))
      : net.connect({ host: input.host, port: input.port }, () => speak(socket));
    const lines: string[] = [];
    function speak(stream: net.Socket) {
      const message = [
        `EHLO practiq`,
        input.user ? `AUTH LOGIN` : "",
        input.user ? Buffer.from(input.user).toString("base64") : "",
        input.user ? Buffer.from(input.pass).toString("base64") : "",
        `MAIL FROM:<${input.from.match(/<([^>]+)>/)?.[1] || input.from}>`,
        `RCPT TO:<${input.to}>`,
        `DATA`,
        `Subject: ${input.subject}\r\nTo: ${input.to}\r\n\r\n${input.body}\r\n.`,
        `QUIT`,
      ].filter(Boolean);
      let index = 0;
      stream.on("data", () => {
        const line = message[index];
        index += 1;
        if (!line) {
          stream.end();
          resolve();
          return;
        }
        stream.write(`${line}\r\n`);
      });
    }
    socket.on("error", reject);
    void lines;
  });
}
