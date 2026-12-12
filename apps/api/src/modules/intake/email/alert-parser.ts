/**
 * Reads a lead out of a lead-alert email (from a property portal or any other sender).
 *
 * Portals do not publish their alert templates and change them without notice, so this does not
 * depend on one layout. It looks for labelled values ("Mobile: 98...", "Name - Priya", or a table
 * cell "Email" followed by the value) under common label names. It never guesses: a number or
 * address that is not under a recognised label is not used, because alert emails also carry the
 * portal's own helpline numbers and addresses. What it could not find is reported, and the email is
 * kept in the source's log so a person can see it.
 */

export interface AlertFields {
  name?: string;
  phone?: string;
  email?: string;
  city?: string;
  message?: string;
}

export type AlertField = keyof AlertFields;

/** Label names, compared after lowercasing and dropping punctuation. */
export const LABELS: Record<AlertField, string[]> = {
  name: [
    'name',
    'full name',
    'buyer name',
    'customer name',
    'client name',
    'contact name',
    'contact person',
    'lead name',
    'sender name',
    'enquirer name',
    'inquirer name',
    'buyers name',
  ],
  phone: [
    'mobile',
    'mobile no',
    'mobile number',
    'mobile num',
    'phone',
    'phone no',
    'phone number',
    'contact no',
    'contact number',
    'contact',
    'buyer mobile',
    'buyers mobile',
    'customer mobile',
    'buyer phone',
    'customer phone',
    'cell',
    'cell no',
  ],
  email: ['email', 'email id', 'email address', 'e mail', 'e mail id', 'mail id', 'buyer email', 'customer email', 'buyers email'],
  city: ['city', 'location', 'locality', 'buyer city', 'customer city'],
  message: ['message', 'requirement', 'requirements', 'query', 'comment', 'comments', 'remarks', 'enquiry', 'inquiry'],
};

const LABEL_TO_FIELD = new Map<string, AlertField>();
for (const [field, labels] of Object.entries(LABELS) as [AlertField, string[]][]) for (const l of labels) LABEL_TO_FIELD.set(l, field);

const normLabel = (s: string) =>
  s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z]+/g, ' ')
    .trim();

/** "Label: value", "Label - value", "Label | value" or "Label<TAB>value" (a table row). */
const PAIR = /^([A-Za-z][A-Za-z .'’/_-]{0,40}?)\s*(?::|\||\t|\s[-–—]\s|=)\s*(.*)$/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
/** Digits with optional +, spaces, dots, dashes or brackets between them: at least 8 digits. */
const PHONE_RE = /\+?\(?\d[\d\s().-]{6,18}\d/;

/** Turns an HTML email into lines of text: table cells become tab-separated, blocks become lines. */
export function htmlToLines(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(td|th)>/gi, '\t')
      .replace(/<\/(tr|p|div|li|h[1-6]|table|ul|ol)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .split('\n')
    .map((l) =>
      l
        .split('\t')
        .map((c) => c.replace(/[ \u00a0]+/g, ' ').trim())
        .filter(Boolean)
        .join('\t'),
    )
    .join('\n');
}

function decodeEntities(s: string) {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)));
}

/** Cleans one value for its field; undefined when it is not a usable value of that kind. */
function clean(field: AlertField, raw: string): string | undefined {
  const v = raw.replace(/\s+/g, ' ').trim();
  if (!v) return undefined;
  switch (field) {
    case 'phone': {
      const m = PHONE_RE.exec(v);
      if (!m) return undefined;
      const digits = m[0].replace(/\D/g, '');
      return digits.length >= 8 && digits.length <= 15 ? m[0].replace(/[\s().-]/g, '') : undefined;
    }
    case 'email':
      return EMAIL_RE.exec(v)?.[0].toLowerCase();
    case 'name':
      // A name has letters and is not itself an address or a number.
      return /\p{L}/u.test(v) && !EMAIL_RE.test(v) && v.length <= 120 ? v : undefined;
    case 'city':
      return v.length <= 80 ? v : v.slice(0, 80);
    case 'message':
      return v.slice(0, 2000);
  }
}

export function extractAlertFields(text: string): AlertFields {
  const out: AlertFields = {};
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const set = (field: AlertField, raw: string) => {
    if (out[field] !== undefined) return true;
    const v = clean(field, raw);
    if (v !== undefined) out[field] = v;
    return v !== undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // A table row can hold several label/value cells: "Name<TAB>Priya<TAB>Mobile<TAB>98...".
    const cells = line.split('\t');
    if (cells.length > 2) {
      for (let c = 0; c + 1 < cells.length; c++) {
        const f = LABEL_TO_FIELD.get(normLabel(cells[c].replace(/:$/, '')));
        if (f && set(f, cells[c + 1])) c++;
      }
      continue;
    }
    const m = PAIR.exec(line);
    if (m) {
      const f = LABEL_TO_FIELD.get(normLabel(m[1]));
      if (f) {
        if (m[2].trim()) set(f, m[2]);
        else if (i + 1 < lines.length && !isLabel(lines[i + 1])) set(f, lines[++i]);
        continue;
      }
    }
    // A label alone on its line, with the value on the next line.
    const alone = LABEL_TO_FIELD.get(normLabel(line.replace(/:$/, '')));
    if (alone && i + 1 < lines.length && !isLabel(lines[i + 1])) set(alone, lines[++i]);
  }
  return out;
}

function isLabel(line: string) {
  const m = PAIR.exec(line);
  return LABEL_TO_FIELD.has(normLabel(line.replace(/:$/, ''))) || (!!m && LABEL_TO_FIELD.has(normLabel(m[1])));
}
