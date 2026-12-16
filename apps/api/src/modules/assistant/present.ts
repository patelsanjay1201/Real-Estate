/** Shapes service results for the model: money in the currency people read, dates in the organization's timezone. */

/** "₹45,00,000 (45 lakh)" from 450000000 paise; other currencies as "USD 1,200.50". */
export function money(currency: string, minor: bigint): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const major = abs / 100n;
  const cents = abs % 100n;
  const sign = negative ? '-' : '';
  if (currency === 'INR') {
    const r = Number(major);
    const words = r >= 1e7 ? `${+(r / 1e7).toFixed(2)} crore` : r >= 1e5 ? `${+(r / 1e5).toFixed(2)} lakh` : null;
    return `${sign}₹${r.toLocaleString('en-IN')}${cents ? `.${cents.toString().padStart(2, '0')}` : ''}${words ? ` (${words})` : ''}`;
  }
  return `${sign}${currency} ${Number(major).toLocaleString('en-US')}${cents ? `.${cents.toString().padStart(2, '0')}` : ''}`;
}

/** "2026-12-13 14:05" in the given timezone: for the model's instructions, where an exact day matters. */
export function whenIso(timeZone: string, d: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** "13 Dec 2026, 2:05 pm" in the given timezone: how people in India read a date and time. */
export function when(timeZone: string, d: Date | null | undefined): string | null {
  if (!d) return null;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.day} ${String(p.month).replace('Sept', 'Sep')} ${p.year}, ${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()}`;
}

/**
 * A deep copy safe to send as JSON: { currency, amountMinor } pairs become readable amounts, other
 * BigInts strings, and dates local times.
 */
export function present(value: unknown, timeZone: string): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return when(timeZone, value);
  if (Array.isArray(value)) return value.map((v) => present(v, timeZone));
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (typeof o.currency === 'string' && typeof o.amountMinor === 'bigint') return money(o.currency, o.amountMinor);
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, present(v, timeZone)]));
  }
  return value;
}
