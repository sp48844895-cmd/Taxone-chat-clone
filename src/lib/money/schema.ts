import { z } from "zod";

/** What the Income & Expense page sends for one entry. */
export const moneyEntrySchema = z.object({
  type: z.enum(["INCOME", "EXPENSE"]),
  amount: z.number().positive().max(1e11),
  category: z.string().trim().min(1).max(40),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD."),
  mode: z.enum(["Cash", "UPI", "Bank"]),
  party: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(300).optional(),
  reference: z.string().trim().max(40).optional(),
  bankName: z.string().trim().max(60).optional(),
  bankType: z.enum(["", "Cheque", "NEFT", "RTGS", "IMPS", "Transfer", "Card"]).optional(),
});
