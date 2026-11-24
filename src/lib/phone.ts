export function normalizePhone(input: string): string | null {
  let digits = input.replace(/\D/g, "");
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  if (digits.length === 10) {
    digits = `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = `91${digits.slice(1)}`;
  }
  if (digits.length < 11 || digits.length > 15) {
    return null;
  }
  return digits;
}

export function formatPhone(digits: string): string {
  if (digits.startsWith("91") && digits.length === 12) {
    const local = digits.slice(2);
    return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
  }
  return `+${digits}`;
}

export function isPlaceholderName(name: string, phone: string): boolean {
  const digits = name.replace(/\D/g, "");
  return digits === phone || name.trim().length === 0;
}
