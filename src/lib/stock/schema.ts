import { z } from "zod";

const money = z.number().min(0).max(1e10);
const qty = z.number().min(0).max(1e9);

/** What the Stock page sends for one item. */
export const stockItemSchema = z.object({
  name: z.string().trim().min(2).max(80),
  unit: z.string().trim().min(1).max(12),
  aliases: z.array(z.string().trim().max(60)).max(20).optional(),
  hsn: z.string().trim().max(8).optional(),
  gstRate: z.number().min(0).max(28).optional(),
  purchasePrice: money.optional(),
  salePrice: money.optional(),
  openingStock: z.number().min(-1e9).max(1e9).optional(),
  lowStock: qty.optional(),
  sku: z.string().trim().max(30).optional(),
  category: z.string().trim().max(40).optional(),
});

/** A manual stock in, out or adjustment (ADJUST sets the stock to qty). */
export const stockMoveSchema = z.object({
  type: z.enum(["IN", "OUT", "ADJUST"]),
  qty: qty,
  rate: money.optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD."),
  reason: z.string().trim().max(120).optional(),
});
