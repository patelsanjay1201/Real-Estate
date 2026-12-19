import { base32Decode, base32Encode, hotp, newRecoveryCodes, otpauthUrl, totpAt, verifyTotp } from './totp';

// RFC 4226 appendix D and RFC 6238 appendix B (SHA-1) test vectors.
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');

describe('TOTP', () => {
  it('matches the RFC 4226 HOTP vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, counter) => expect(hotp(RFC_SECRET, counter)).toBe(code));
  });

  it('matches the RFC 6238 SHA-1 vectors (8 digits truncated to the same algorithm)', () => {
    expect(hotp(RFC_SECRET, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(hotp(RFC_SECRET, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(hotp(RFC_SECRET, Math.floor(1234567890 / 30), 8)).toBe('89005924');
    expect(hotp(RFC_SECRET, Math.floor(20000000000 / 30), 8)).toBe('65353130');
  });

  it('round-trips base32', () => {
    const b32 = base32Encode(RFC_SECRET);
    expect(b32).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(b32).equals(RFC_SECRET)).toBe(true);
  });

  it('accepts the current code and one step of drift, nothing further, and only six digits', () => {
    const secret = base32Encode(RFC_SECRET);
    const t = 1_700_000_000_000;
    const step = Math.floor(t / 30_000);
    expect(verifyTotp(secret, totpAt(secret, t), t)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, t - 30_000), t)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, t + 30_000), t)).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, t - 90_000), t)).toBeNull();
    expect(verifyTotp(secret, '12345', t)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', t)).toBeNull();
  });

  it('builds an otpauth URL authenticator apps read', () => {
    const url = otpauthUrl('ABC', 'a@b.test');
    expect(url).toMatch(/^otpauth:\/\/totp\/Real%20Estate%20OS%3Aa%40b\.test\?secret=ABC&issuer=Real\+Estate\+OS/);
  });

  it('makes ten distinct recovery codes', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    codes.forEach((c) => expect(c).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/));
  });
});
