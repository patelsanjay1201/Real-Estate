/** Money travels as a string of integer minor units (paise) so no precision is lost in JSON. */
export const MINOR_UNITS = /^[1-9]\d{0,15}$/;
export const toMinorString = (v: bigint | null | undefined) => (v === null || v === undefined ? null : v.toString());
