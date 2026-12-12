import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { businessRule } from '../../common/errors';

/**
 * Encrypts credentials that organizations give the app (a Facebook Page token) with AES-256-GCM and
 * SECRETS_KEY. The ciphertext is bound to its record (`context`, e.g. organization and source id),
 * so it cannot be copied to another record and used there. The key lives only in the environment.
 */
@Injectable()
export class SecretBox {
  private readonly key: Buffer | null;

  constructor(config: ConfigService) {
    const k = config.get<string>('SECRETS_KEY');
    this.key = k ? Buffer.from(k, 'base64') : null;
  }

  get configured() {
    return !!this.key;
  }

  seal(plaintext: string, context: string): string {
    const key = this.requireKey();
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(context, 'utf8'));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
  }

  open(sealed: string, context: string): string {
    const key = this.requireKey();
    if (!sealed.startsWith('v1:')) throw new Error('Unknown secret format');
    const raw = Buffer.from(sealed.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(context, 'utf8'));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  }

  private requireKey(): Buffer {
    if (!this.key) {
      throw businessRule(
        'SECRETS_NOT_CONFIGURED',
        'The server has no SECRETS_KEY, so it cannot store or use credentials such as a Page token',
      );
    }
    return this.key;
  }
}
