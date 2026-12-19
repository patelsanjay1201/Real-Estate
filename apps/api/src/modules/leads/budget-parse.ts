/**
 * Reads a budget the way Indian buyers and portals write it, into paise (fix list F-07, F-19):
 * "85 L", "85 lakh", "1.1 Cr", "1.1 - 1.25 Cr", "75L to 90L", "85,00,000", "₹ 8500000", "upto 1 crore".
 * A single amount is the upper limit (what the buyer can spend). Returns null when nothing can be
 * read with confidence, so the text is kept as it was and nothing is invented.
 */
const UNIT: Record<string, bigint> = {
  l: 100_000n,
  lac: 100_000n,
  lacs: 100_000n,
  lakh: 100_000n,
  lakhs: 100_000n,
  cr: 10_000_000n,
  crs: 10_000_000n,
  crore: 10_000_000n,
  crores: 10_000_000n,
  k: 1_000n,
};

/** Rupees as a decimal string times a unit, in paise, without floating point. */
function toPaise(num: string, unit: bigint): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(num);
  if (!m) return null;
  const whole = BigInt(m[1]);
  const frac = m[2] ?? '';
  const scale = 10n ** BigInt(frac.length);
  const rupees = (whole * scale + BigInt(frac || '0')) * unit;
  if (rupees % scale !== 0n) return null;
  return (rupees / scale) * 100n;
}

export function parseBudget(text: string | null | undefined): { minMinor: bigint | null; maxMinor: bigint } | null {
  if (!text) return null;
  const t = text
    .toLowerCase()
    .replace(/₹|rs\.?|inr/g, ' ')
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const amount = String.raw`(\d+(?:\.\d+)?)\s*(lakhs?|lacs?|l|crores?|crs?|cr|k)?\b`;
  const range = new RegExp(String.raw`${amount}\s*(?:-|–|to)\s*${amount}`).exec(t);
  const value = (num: string, unitWord: string | undefined, fallbackUnit?: string) => {
    const u = unitWord ?? fallbackUnit;
    if (u) return toPaise(num, UNIT[u]);
    // A bare number counts only when it is clearly rupees (at least 1 lakh, a whole number).
    if (!/^\d+$/.test(num) || BigInt(num) < 100_000n) return null;
    return BigInt(num) * 100n;
  };
  // The first amount that reads as money ("2 BHK, budget 85 L" skips the 2).
  const one = [...t.matchAll(new RegExp(amount, 'g'))].find((m) => value(m[1], m[2]) !== null);
  if (range) {
    // "1.1 - 1.25 Cr": the unit written once applies to both.
    const lo = value(range[1], range[2], range[4]);
    const hi = value(range[3], range[4], range[2]);
    if (lo === null || hi === null || lo <= 0n || hi < lo) return null;
    return { minMinor: lo, maxMinor: hi };
  }
  if (one) {
    const v = value(one[1], one[2]);
    if (v === null || v <= 0n) return null;
    return { minMinor: null, maxMinor: v };
  }
  return null;
}

/** "3 BHK", "3bhk", "3 bed" → 3; otherwise null. */
export function parseBedrooms(text: string | null | undefined): number | null {
  const m = /\b(\d{1,2})\s*(?:bhk|bed(?:room)?s?|rk)\b/i.exec(text ?? '');
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 20 ? n : null;
}

/**
 * Reads a budget out of free text a buyer wrote, such as a website form message or a lead form
 * answer (fix list F-19). Stricter than parseBudget: an amount counts only on a line about the
 * budget, or when it carries lakh or crore, so phone numbers and areas are never read as money.
 */
export function budgetFromMessage(text: string | null | undefined): { minMinor: bigint | null; maxMinor: bigint } | null {
  if (!text) return null;
  for (const line of text.split(/\r?\n/)) {
    const m = /budget(.*)$/i.exec(line);
    // Only the phrase right after "budget", so a phone number later in the line is never read as money.
    const phrase = m?.[1].replace(/^[\s?:–-]+/, '').split(/[,;](?!\d)|\.\s/)[0];
    const found = phrase ? parseBudget(phrase) : null;
    if (found) return found;
  }
  const t = text.toLowerCase().replace(/(\d),(?=\d)/g, '$1');
  const unit = String.raw`(?:lakhs?|lacs?|l|crores?|crs?|cr)\b`;
  const num = String.raw`\d+(?:\.\d+)?`;
  const re = new RegExp(String.raw`${num}\s*(?:${unit})?\s*(?:-|–|to)\s*${num}\s*${unit}|${num}\s*${unit}`);
  const hit = re.exec(t);
  return hit ? parseBudget(hit[0]) : null;
}
