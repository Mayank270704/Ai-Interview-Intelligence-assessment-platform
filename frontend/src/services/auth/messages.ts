/**
 * What to tell someone when signing in or signing up fails.
 *
 * The shared API client's messages are written for the interview endpoints, so
 * on these two forms they mislead: a wrong password (the backend relays
 * Supabase's 400, or its own 401) would read as "Something went wrong on our
 * end" or "Your session has expired", and a 502 as "The AI service didn't
 * respond". This maps the same status codes to sign-in language. The client
 * and its token handling are untouched.
 *
 * Takes any thrown value; reads `status` from an ApiError without importing
 * it, so this stays a plain module the unit tests can load directly.
 */

export type AuthFlow = "login" | "signup";

function statusOf(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    return error.status;
  }
  return null;
}

function messageOf(error: unknown): string | null {
  return error instanceof Error && error.message ? error.message : null;
}

export function authErrorMessage(flow: AuthFlow, error: unknown): string {
  const status = statusOf(error);

  if (flow === "login" && (status === 400 || status === 401)) {
    return "That email and password don't match an account. Check both and try again. If you signed up recently, confirm your email address first.";
  }
  if (flow === "signup" && status === 400) {
    return "We couldn't create an account with this email address. If you already have an account, log in instead.";
  }
  if (flow === "signup" && status === 422) {
    return "Check your details: enter a valid email address and a password of 8 to 128 characters.";
  }
  if (status === 502) {
    return "The sign-in service isn't responding right now. Try again in a moment.";
  }
  // 0 (network), 429 (rate limit, with the server's wait advice) and 503 (not
  // configured) already carry accurate, actionable messages from the client.
  return messageOf(error) ?? "Something went wrong. Try again in a moment.";
}
