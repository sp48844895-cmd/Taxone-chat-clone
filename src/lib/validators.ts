import { z } from "zod";

import type { TemplateParam } from "@/lib/types";

export const loginSchema = z.object({
  /** An email, or a customer's WhatsApp number. */
  email: z.string().trim().min(3).max(200),
  password: z.string().min(1).max(200),
});

export const registerSchema = z.object({
  firmName: z.string().trim().min(2).max(120),
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(200),
  password: z.string().min(8).max(200),
});

export const clientSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(8).max(24),
  gstin: z.string().trim().max(15).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
});

export const clientPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().min(8).max(24).optional(),
    gstin: z.string().trim().max(15).optional(),
    notes: z.string().trim().max(2000).optional(),
    tallyMode: z.enum(["AUTO", "REVIEW"]).optional(),
    tallyConfidence: z.number().min(0).max(1).optional(),
    summaryLanguage: z.enum(["HINGLISH", "HINDI", "ENGLISH"]).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "Nothing to update." });

export const textMessageSchema = z.object({
  clientId: z.string().min(1),
  body: z.string().trim().min(1).max(4096),
});

export const templateMessageSchema = z.object({
  clientId: z.string().min(1),
  templateId: z.string().min(1),
  params: z.record(z.string(), z.string().max(512)),
});

export const mockInboundSchema = z.object({
  clientId: z.string().min(1),
  kind: z.enum(["text", "document", "image"]),
  body: z.string().trim().max(4096).optional().default(""),
  file: z.object({ name: z.string().max(120), mime: z.string().max(100), data: z.string().max(14_000_000) }).optional(),
});

export const staffSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(200),
  password: z.string().min(8).max(200),
});

export const templateParamSchema: z.ZodType<TemplateParam> = z.object({
  key: z.string(),
  label: z.string(),
  fill: z.enum(["client", "staff", "workspace", "manual"]),
  placeholder: z.string().optional(),
});

export function parseTemplateParams(value: unknown): TemplateParam[] {
  const result = z.array(templateParamSchema).safeParse(value);
  return result.success ? result.data : [];
}

export function fieldError(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) {
    return "Invalid input.";
  }
  const path = issue.path.join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}
