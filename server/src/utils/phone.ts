/**
 * Bangladesh mobile phone validation and E.164 normalization (D7B).
 *
 * Accepted input formats:
 * - National:      01[3-9]XXXXXXXX   (11 digits)
 * - International: +8801[3-9]XXXXXXXX (14 characters)
 *
 * Both normalize to canonical E.164 format: +8801XXXXXXXXX.
 */

const NATIONAL_BD_PHONE_REGEX = /^01[3-9]\d{8}$/;
const INTERNATIONAL_BD_PHONE_REGEX = /^\+8801[3-9]\d{8}$/;

/**
 * Checks whether a phone number is a valid Bangladesh mobile number
 * in either national (01XXXXXXXXX) or international (+8801XXXXXXXXX) format.
 */
export function isValidBangladeshPhone(phone: string): boolean {
  const trimmed = phone.trim();
  return (
    NATIONAL_BD_PHONE_REGEX.test(trimmed) ||
    INTERNATIONAL_BD_PHONE_REGEX.test(trimmed)
  );
}

/**
 * Validates and normalizes a Bangladesh mobile number to canonical E.164
 * format (+8801XXXXXXXXX). Throws an Error for unsupported or invalid formats.
 */
export function normalizeBangladeshPhone(phone: string): string {
  const trimmed = phone.trim();

  if (INTERNATIONAL_BD_PHONE_REGEX.test(trimmed)) {
    return trimmed;
  }

  if (NATIONAL_BD_PHONE_REGEX.test(trimmed)) {
    // Drop the leading '0' and prefix '+880'
    return `+880${trimmed.slice(1)}`;
  }

  throw new Error(
    'Invalid Bangladesh mobile number. Use 01XXXXXXXXX or +8801XXXXXXXXX.'
  );
}
