import { ALL_CODES } from './labels';

const UUID = /\(?\s*(?:id:?\s*)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*\)?/gi;

/**
 * Makes an answer readable for people who never see the database: codes such as PORTAL_MAGICBRICKS
 * or new_inquiry become their names, and ids are removed. The model is asked to write this way; this
 * catches what a small model still lets through. Returns the text and what was changed.
 */
export function plainAnswer(text: string, stages: { key: string; name: string }[]): { text: string; changed: string[] } {
  const changed: string[] = [];
  let out = text.replace(UUID, (m) => (changed.push('id'), m.startsWith('(') && m.endsWith(')') ? '' : ' '));
  for (const [code, label] of ALL_CODES) {
    const re = new RegExp(`\\b${code}\\b`, 'g');
    if (re.test(out)) {
      changed.push(code);
      out = out.replace(re, label);
    }
  }
  for (const s of [...stages].sort((a, b) => b.key.length - a.key.length)) {
    if (!s.key.includes('_')) continue;
    const re = new RegExp(`\\b${s.key}\\b`, 'g');
    if (re.test(out)) {
      changed.push(s.key);
      out = out.replace(re, s.name);
    }
  }
  return {
    text: out
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/ ([.,])/g, '$1')
      .trim(),
    changed: [...new Set(changed)],
  };
}
