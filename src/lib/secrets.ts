import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "crypto";

export function deriveKey(secret: string): Buffer {
  return scryptSync(secret, "practiq-wa-v1", 32);
}

export function encryptSecret(plain: string, secret: string): string {
  if (!plain) {
    return "";
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${body.toString("base64url")}`;
}

export function decryptSecret(packed: string, secret: string): string {
  if (!packed) {
    return "";
  }
  const [ivPart, tagPart, bodyPart] = packed.split(".");
  if (!ivPart || !tagPart || !bodyPart) {
    return "";
  }
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret), Buffer.from(ivPart, "base64url"));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(bodyPart, "base64url")), decipher.final()]);
  return plain.toString("utf8");
}
