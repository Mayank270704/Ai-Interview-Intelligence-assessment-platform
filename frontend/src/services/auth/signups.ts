/**
 * Whether new accounts can be created here, and where to ask for one when not.
 *
 * NEXT_PUBLIC_SIGNUPS_OPEN is read at build time (Next inlines NEXT_PUBLIC_
 * values), so changing it needs a rebuild. Only the exact value "true" opens
 * signups; anything else, including no value, keeps them invite only.
 */

export function parseSignupsOpen(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === "true";
}

// Written out in full so Next can inline the value into the browser bundle.
export const SIGNUPS_OPEN = parseSignupsOpen(process.env.NEXT_PUBLIC_SIGNUPS_OPEN);

export const INVITE_URL = "https://www.linkedin.com/in/mayank-swaroop-nandan-a096aa327/";

/** The header's link to /signup: what it offers depends on whether signups are open. */
export function signupLinkLabel(open: boolean): string {
  return open ? "Sign up" : "Get an invite";
}
