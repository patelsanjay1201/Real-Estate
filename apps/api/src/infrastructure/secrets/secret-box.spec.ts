import { ConfigService } from '@nestjs/config';
import { SecretBox } from './secret-box';

const box = (key?: string) => new SecretBox(new ConfigService(key ? { SECRETS_KEY: key } : {}));
const KEY = Buffer.alloc(32, 7).toString('base64');

describe('SecretBox', () => {
  it('opens what it sealed, for the same record only', () => {
    const b = box(KEY);
    const sealed = b.seal('page-token-123', 'intake_source:a:b');
    expect(sealed).toMatch(/^v1:/);
    expect(sealed).not.toContain('page-token');
    expect(b.open(sealed, 'intake_source:a:b')).toBe('page-token-123');
    expect(() => b.open(sealed, 'intake_source:a:c')).toThrow();
  });

  it('gives a different ciphertext each time and detects tampering', () => {
    const b = box(KEY);
    const one = b.seal('x', 'c');
    expect(b.seal('x', 'c')).not.toBe(one);
    const raw = Buffer.from(one.slice(3), 'base64');
    raw[raw.length - 1] ^= 1;
    expect(() => b.open(`v1:${raw.toString('base64')}`, 'c')).toThrow();
  });

  it('refuses to work without SECRETS_KEY or with another key', () => {
    expect(box().configured).toBe(false);
    expect(() => box().seal('x', 'c')).toThrow(/SECRETS_KEY/);
    const sealed = box(KEY).seal('x', 'c');
    expect(() => box(Buffer.alloc(32, 8).toString('base64')).open(sealed, 'c')).toThrow();
  });
});
