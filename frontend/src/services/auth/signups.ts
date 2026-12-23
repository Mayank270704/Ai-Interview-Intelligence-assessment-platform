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

/** Where invite requests go. Change it here; the page and its mailto: link follow. */
export const INVITE_EMAIL = "mayanknandan27@gmail.com";

export const INVITE_SUBJECT = "Invite request: Interview Intelligence";
export const INVITE_BODY = "Hi Mayank, I'd like to try Interview Intelligence.\nMy name:\nWhy I'd like to try it:";

/**
 * A mailto: link with the subject and body filled in. Both are percent-encoded
 * (spaces as %20, never "+"), and line breaks are sent as CRLF (%0D%0A), as
 * RFC 6068 asks, so every mail app shows them as new lines.
 */
export function inviteMailto(
  address: string = INVITE_EMAIL,
  subject: string = INVITE_SUBJECT,
  body: string = INVITE_BODY,
): string {
  const encode = (value: string) => encodeURIComponent(value.replace(/\r?\n/g, "\r\n"));
  return `mailto:${address}?subject=${encode(subject)}&body=${encode(body)}`;
}

/** The header's link to /signup: what it offers depends on whether signups are open. */
export function signupLinkLabel(open: boolean): string {
  return open ? "Sign up" : "Get an invite";
}
