/** File types customers send for KYC and agreements, recognized from their first bytes (never from the name or header). */
export const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedType = (typeof ALLOWED_TYPES)[number];

export function sniffType(buf: Buffer): AllowedType | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP')
    return 'image/webp';
  return null;
}

const EXT: Record<AllowedType, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/**
 * A display name safe to store and to send back in Content-Disposition: no folders, no control or
 * quote characters, at most 200 characters, and an extension that matches the real type.
 */
export function safeFileName(original: string | undefined, type: AllowedType): string {
  const base = (original ?? '').split(/[\\/]/).pop() ?? '';
  const kept = [...base].filter((ch) => {
    const c = ch.charCodeAt(0);
    return c >= 0x20 && c !== 0x7f && !'"<>|*?:'.includes(ch);
  });
  const name = kept.join('').replace(/\s+/g, ' ').trim();
  const stem = name.replace(/\.[^.]*$/, '') || 'document';
  return `${stem.slice(0, 190)}${EXT[type]}`;
}
