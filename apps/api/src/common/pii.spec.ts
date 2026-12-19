import { canSeePii, maskEmail, maskPhone, piiFor } from './pii';

describe('PII masking', () => {
  it('keeps the country code and last three digits of a phone number', () => {
    expect(maskPhone('+919812345678')).toBe('+91*******678');
    expect(maskPhone('+14155550123')).toBe('+1*******123');
    expect(maskPhone('9812345678')).toBe('*******678');
    expect(maskPhone('123')).toBe('***');
    expect(maskPhone(null)).toBeNull();
  });

  it('keeps the first letter and the domain of an email', () => {
    expect(maskEmail('rahul.sharma@gmail.com')).toBe('r***@gmail.com');
    expect(maskEmail('a@b.test')).toBe('a***@b.test');
    expect(maskEmail('broken')).toBe('***');
    expect(maskEmail(null)).toBeNull();
  });

  it('masks only for members without customer:pii:read', () => {
    const without = piiFor({ permissions: new Set(['lead:read']) });
    const withIt = piiFor({ permissions: new Set(['lead:read', 'customer:pii:read']) });
    expect(without.masked).toBe(true);
    expect(without.phone('+919812345678')).toBe('+91*******678');
    expect(withIt.phone('+919812345678')).toBe('+919812345678');
    expect(withIt.email('x@y.test')).toBe('x@y.test');
    expect(canSeePii({ permissions: new Set() })).toBe(false);
  });
});
