/**
 * Password strength validation helper (00-original-requirements.md).
 * Rules: minimum 6 characters, at least one uppercase and one lowercase English letter.
 */

export type PasswordValidationResult =
  | { valid: true }
  | { valid: false; message: string };

const MIN_PASSWORD_LENGTH = 6;
const HAS_UPPERCASE_REGEX = /[A-Z]/;
const HAS_LOWERCASE_REGEX = /[a-z]/;

/**
 * Validates a raw password against KrishiHaat's password policy.
 */
export function validatePassword(password: string): PasswordValidationResult {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      message: 'Password must be at least 6 characters long.',
    };
  }

  if (!HAS_UPPERCASE_REGEX.test(password)) {
    return {
      valid: false,
      message: 'Password must contain at least one uppercase letter.',
    };
  }

  if (!HAS_LOWERCASE_REGEX.test(password)) {
    return {
      valid: false,
      message: 'Password must contain at least one lowercase letter.',
    };
  }

  return { valid: true };
}
