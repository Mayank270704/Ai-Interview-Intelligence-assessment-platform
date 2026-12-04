/**
 * Client-side checks for the sign-in forms, mirroring the API's own limits
 * (backend app/schemas/auth.py): email 3-255 characters, signup password
 * 8-128, login password 1-128. The server stays the authority; these exist so
 * people hear about a typo before a round trip, in words that say how to fix it.
 *
 * Each returns an error message, or null when the value is acceptable.
 */

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
const EMAIL_MAX = 255;

// Deliberately loose: one @, something on each side, a dot in the domain.
// Anything stricter rejects real addresses; the server has the final say.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmail(value: string): string | null {
  const email = value.trim();
  if (email.length === 0) {
    return "Enter your email address.";
  }
  if (email.length > EMAIL_MAX || !EMAIL_SHAPE.test(email)) {
    return "Enter an email address in the format name@example.com.";
  }
  return null;
}

export function validateLoginPassword(value: string): string | null {
  if (value.length === 0) {
    return "Enter your password.";
  }
  if (value.length > PASSWORD_MAX) {
    return `Passwords are at most ${PASSWORD_MAX} characters.`;
  }
  return null;
}

export function validateNewPassword(value: string): string | null {
  if (value.length === 0) {
    return "Create a password.";
  }
  if (value.length < PASSWORD_MIN) {
    return `Use at least ${PASSWORD_MIN} characters. You have ${value.length}.`;
  }
  if (value.length > PASSWORD_MAX) {
    return `Use at most ${PASSWORD_MAX} characters.`;
  }
  return null;
}
