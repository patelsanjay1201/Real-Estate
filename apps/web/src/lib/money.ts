/**
 * Money arrives from the API as a string of minor units (paise) so nothing is lost
 * in JSON. Format it without converting through a float.
 */
export function formatMoney(minor: string | null | undefined, currency = 'INR'): string {
  if (!minor) return '—';
  const neg = minor.startsWith('-');
  const digits = (neg ? minor.slice(1) : minor).padStart(3, '0');
  const decimal = `${neg ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
  // Intl accepts a decimal string and formats it exactly.
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(decimal as unknown as number);
}

/** Parses a typed amount like "75,00,000" or "7500000.50" into minor units, or null if invalid. */
export function toMinor(input: string): string | null {
  const clean = input.replace(/[,\s₹]/g, '');
  const m = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!m) return null;
  const minor = (BigInt(m[1]) * BigInt(100) + BigInt((m[2] ?? '').padEnd(2, '0'))).toString();
  return minor === '0' ? null : minor;
}
