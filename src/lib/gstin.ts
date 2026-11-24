const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function normalizeGstin(input: string | null | undefined): string | null {
  const value = (input ?? "").trim().toUpperCase();
  if (!value) {
    return null;
  }
  return value;
}

export function isValidGstin(value: string): boolean {
  return GSTIN_PATTERN.test(value);
}
