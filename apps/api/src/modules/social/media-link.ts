import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/**
 * Signed, expiring links to a media file's JPEG copy (ADR 0035). Meta fetches images from a public
 * address without signing in, so the link itself is the permission: it names one organization and one
 * file, says until when it works, and carries an HMAC-SHA256 over both. The key is derived from
 * SECRETS_KEY for this purpose only. Nothing in the link can be changed without breaking the signature.
 */
export class MediaLinkSigner {
  private readonly key: Buffer | null;

  constructor(secretsKeyBase64: string | undefined) {
    this.key = secretsKeyBase64
      ? Buffer.from(hkdfSync('sha256', Buffer.from(secretsKeyBase64, 'base64'), Buffer.alloc(0), 'reos media links v1', 32))
      : null;
  }

  get configured() {
    return !!this.key;
  }

  sign(organizationId: string, mediaId: string, expiresAt: Date): string {
    if (!this.key) throw new Error('SECRETS_KEY is not set');
    const payload = `${organizationId}.${mediaId}.${Math.floor(expiresAt.getTime() / 1000)}`;
    return `${Buffer.from(payload).toString('base64url')}.${this.mac(payload)}`;
  }

  /** The organization and file a token names, or null if it is malformed, tampered with or expired. */
  verify(token: string, now = new Date()): { organizationId: string; mediaId: string } | null {
    if (!this.key || token.length > 300) return null;
    const [body, sig, ...rest] = token.split('.');
    if (!body || !sig || rest.length) return null;
    let payload: string;
    try {
      payload = Buffer.from(body, 'base64url').toString('utf8');
    } catch {
      return null;
    }
    const expected = Buffer.from(this.mac(payload));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const m = /^([0-9a-f-]{36})\.([0-9a-f-]{36})\.(\d{1,12})$/.exec(payload);
    if (!m) return null;
    if (Number(m[3]) * 1000 <= now.getTime()) return null;
    return { organizationId: m[1], mediaId: m[2] };
  }

  private mac(payload: string) {
    return createHmac('sha256', this.key!).update(payload).digest('base64url');
  }
}
