/**
 * Turning the cost of an AI call into credits.
 *
 * One credit is worth a fixed amount of rupees (10 paise unless configured).
 * A call that cost anything at all uses at least one credit; a call that
 * failed and cost nothing uses none.
 */
export const DEFAULT_CREDIT_VALUE_INR = 0.1;

export function creditValueInr(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env.CREDIT_VALUE_INR);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_CREDIT_VALUE_INR;
}

export function creditsForCost(costInr: number, valueInr = DEFAULT_CREDIT_VALUE_INR): number {
  if (!Number.isFinite(costInr) || costInr <= 0) return 0;
  return Math.max(1, Math.ceil(costInr / valueInr - 1e-9));
}

/** At or below this balance the business is told it is running low. */
export const LOW_BALANCE = 50;
