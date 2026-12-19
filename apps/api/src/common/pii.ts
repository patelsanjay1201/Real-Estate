import { parsePhoneNumberFromString } from 'libphonenumber-js';
import type { TenantContext } from './tenant-context';

/**
 * Personal data masking (design section 4): customers' phone numbers and emails are masked in
 * responses unless the member holds customer:pii:read. Marketing Manager works without it.
 * Masking happens in response mappers only; filters and duplicate checks still use the real values.
 */
export const canSeePii = (ctx: Pick<TenantContext, 'permissions'>) => ctx.permissions.has('customer:pii:read');

/** "+919812345678" -> "+91*******678": country code and last three digits stay, so people can tell leads apart. */
export function maskPhone(phone: string): string;
export function maskPhone(phone: string | null): string | null;
export function maskPhone(phone: string | null): string | null {
  if (!phone) return phone;
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return '*'.repeat(digits.length);
  const cc = phone.trim().startsWith('+') ? (parsePhoneNumberFromString(phone.trim())?.countryCallingCode ?? '') : '';
  const tail = digits.slice(-3);
  return `${cc ? `+${cc}` : ''}${'*'.repeat(digits.length - cc.length - tail.length)}${tail}`;
}

/** "rahul.sharma@gmail.com" -> "r***@gmail.com". The domain stays (useful for attribution), the person does not. */
export function maskEmail(email: string | null): string | null {
  if (!email) return email;
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email[0]}***${email.slice(at)}`;
}

/** Masks phone, altPhone and email on any object that has them, when the member may not see them. */
export function piiFor(ctx: Pick<TenantContext, 'permissions'>) {
  const show = canSeePii(ctx);
  return {
    masked: !show,
    phone: (p: string | null) => (show ? p : maskPhone(p)),
    email: (e: string | null) => (show ? e : maskEmail(e)),
  };
}
