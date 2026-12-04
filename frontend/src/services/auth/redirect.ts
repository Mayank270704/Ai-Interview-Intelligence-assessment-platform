/**
 * Where to send someone after they sign in.
 *
 * `next` arrives in the query string, so anyone can craft it. Only a path on
 * this site is honoured; an absolute URL ("https://evil.example"), a
 * protocol-relative one ("//evil.example"), a backslash variant that browsers
 * normalise into one, or a script URL falls back to the default. Without this
 * check the login page is an open redirect: a genuine sign-in on this domain
 * that hands the user to a look-alike site.
 */

export const DEFAULT_AFTER_LOGIN = "/dashboard";

/** Pages that would loop straight back into the sign-in flow. */
const AUTH_PATHS = new Set(["/login", "/signup"]);

const PLACEHOLDER_ORIGIN = "http://internal.invalid";

export function safeNextPath(raw: string | null | undefined, fallback: string = DEFAULT_AFTER_LOGIN): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) {
    return fallback;
  }
  // Must be a root-relative path. "//host" and "/\host" are not: browsers treat
  // both as a different origin.
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return fallback;
  }
  // Control characters and backslashes have no place in an internal path and
  // are how parser differentials get smuggled through.
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) {
    return fallback;
  }

  let url: URL;
  try {
    url = new URL(raw, PLACEHOLDER_ORIGIN);
  } catch {
    return fallback;
  }
  if (url.origin !== PLACEHOLDER_ORIGIN) {
    return fallback;
  }
  if (AUTH_PATHS.has(url.pathname.replace(/\/+$/, "") || "/")) {
    return fallback;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Carry a still-valid `next` across the login and signup pages. */
export function withNext(path: string, next: string | null | undefined): string {
  const safe = safeNextPath(next, "");
  return safe ? `${path}?next=${encodeURIComponent(safe)}` : path;
}
