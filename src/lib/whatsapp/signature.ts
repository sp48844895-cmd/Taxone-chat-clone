import { createHmac, timingSafeEqual } from "crypto";

export function verifyMetaSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header?.startsWith("sha256=")) {
    return false;
  }
  const received = header.slice("sha256=".length).trim();
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const receivedBuffer = Buffer.from(received, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  if (receivedBuffer.length !== expectedBuffer.length) {
    return false;
  }
  return timingSafeEqual(receivedBuffer, expectedBuffer);
}
