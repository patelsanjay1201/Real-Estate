/**
 * Every number in an answer should come from a tool result (or the question). Numbers that do not are
 * listed with the answer so a person checks them before relying on it (ADR 0025).
 */

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

function normalise(token: string): string | null {
  const plain = token.replace(/,/g, '').replace(/\.$/, '');
  if (!/^\d+(\.\d+)?$/.test(plain)) return null;
  const n = Number(plain);
  return Number.isFinite(n) ? String(n) : null;
}

/** The numbers in a text, normalised ("4,50,000" and "450000" are the same; "45.50" is "45.5"). */
export function numbersIn(text: string): string[] {
  // Numbered-list markers ("1. ", "2) ") are layout, not facts.
  const body = text.replace(/^\s*\d{1,2}[.)]\s/gm, ' ');
  return (body.match(NUMBER) ?? []).map(normalise).filter((n): n is string => n !== null);
}

/** Numbers in the answer found in none of the sources, in order, without repeats. */
export function unverifiedNumbers(answer: string, sources: string[]): string[] {
  const known = new Set(sources.flatMap(numbersIn));
  const out: string[] = [];
  for (const n of numbersIn(answer)) if (!known.has(n) && !out.includes(n)) out.push(n);
  return out;
}
