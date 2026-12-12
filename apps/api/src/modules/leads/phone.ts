import { CountryCode, parsePhoneNumberFromString } from 'libphonenumber-js';

/** Normalises a typed phone number to E.164, or returns null when it is not a valid number. */
export function toE164(input: string, defaultRegion: string): string | null {
  const parsed = parsePhoneNumberFromString(input.trim(), defaultRegion as CountryCode);
  return parsed && parsed.isValid() ? parsed.number : null;
}
