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

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const TIME = /\b\d{1,2}:\d{2}\b/g;

/**
 * The numbers in a text, normalised ("4,50,000" and "450000" are the same; "45.50" is "45.5"). Dates and
 * times count as whole values ("2026-12-12", "12:48"), and ids are ignored, so their digits never make a
 * stray number look verified.
 */
export function numbersIn(text: string): string[] {
  const out: string[] = [];
  const body = text
    .replace(UUID, ' ')
    .replace(DATE, (d) => (out.push(d), ' '))
    .replace(TIME, (t) => (out.push(t.padStart(5, '0')), ' '))
    // Numbered-list markers ("1. ", "2) ") are layout, not facts.
    .replace(/^\s*\d{1,2}[.)]\s/gm, ' ');
  return [...out, ...(body.match(NUMBER) ?? []).map(normalise).filter((n): n is string => n !== null)];
}

/** Numbers in the answer found in none of the sources, in order, without repeats. */
export function unverifiedNumbers(answer: string, sources: string[]): string[] {
  const known = new Set(sources.flatMap(numbersIn));
  const out: string[] = [];
  for (const n of numbersIn(answer)) if (!known.has(n) && !out.includes(n)) out.push(n);
  return out;
}

export interface StatedCount {
  noun: string;
  n: number;
  label?: string;
}

const NOUNS: Record<string, string> = {
  lead: 'leads',
  leads: 'leads',
  inquiry: 'leads',
  inquiries: 'leads',
  enquiry: 'leads',
  enquiries: 'leads',
  task: 'tasks',
  tasks: 'tasks',
  project: 'projects',
  projects: 'projects',
  unit: 'units',
  units: 'units',
  flat: 'units',
  flats: 'units',
  tower: 'towers',
  towers: 'towers',
};
const NOUN = '(?:leads?|inquir(?:y|ies)|enquir(?:y|ies)|tasks?|projects?|units?|flats?|towers?)';
// A word between the number and the thing counted ("new", "open", "available"). It may not itself be a
// thing counted or a joining word, so "8 units and Tower B" is a claim about units, never "8 ... Tower".
const WORD = `(?!(?:${NOUN}|and|or|with|in|of|from|to|for|at|across|per)\\b)[a-z-]+`;
// "10 leads", "2 new leads", "3 open tasks", "5 available units": a number, up to two words, then the thing counted.
const CLAIM = new RegExp(`\\b(\\d[\\d,]*)\\s+(?:(${WORD})\\s+)?(?:(${WORD})\\s+)?(${NOUN})\\b`, 'gi');

/**
 * Counts an answer claims ("2 new leads") that disagree with what the tools said. A claim is right when
 * it equals the total the tools gave for that kind of thing, or a count whose label (a source, stage or
 * status) appears in the same sentence. Kinds of things the tools gave no counts for are left to the
 * general number check. Returns the claims as written, for example "2 new leads".
 */
export function wrongCounts(answer: string, counts: StatedCount[]): string[] {
  const out: string[] = [];
  const sentences = answer.split(/(?<=[.!?\n])\s+/);
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    for (const m of sentence.matchAll(CLAIM)) {
      const noun = NOUNS[m[4].toLowerCase()];
      const n = Number(m[1].replace(/,/g, ''));
      const known = counts.filter((c) => c.noun === noun);
      if (!known.length) continue;
      const ok = known.some((c) => c.n === n && (!c.label || lower.includes(c.label.toLowerCase())));
      if (!ok && !out.includes(m[0])) out.push(m[0]);
    }
  }
  return out;
}
