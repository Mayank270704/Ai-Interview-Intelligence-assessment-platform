/**
 * Which chrome a route gets.
 *
 * - "none": the landing page ships its own navigation, and login and signup
 *   carry the brand in their own two-column frame.
 * - "focus": the interview room. Primary navigation and the account menu step
 *   aside so a long session has nothing to misclick on the way out.
 * - "app": every other route.
 */
export type ShellVariant = "none" | "focus" | "app";

/** The page content wrapper: skip-link target and post-navigation focus target. */
export const CONTENT_ID = "content";

const INTERVIEW_ROOMS = new Set(["/interview/text", "/interview/voice", "/interview/video"]);
const OWN_CHROME = new Set(["/", "/login", "/signup"]);

function normalize(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

export function shellVariantFor(pathname: string | null): ShellVariant {
  const path = normalize(pathname ?? "/");
  if (OWN_CHROME.has(path)) {
    return "none";
  }
  if (INTERVIEW_ROOMS.has(path)) {
    return "focus";
  }
  return "app";
}

/** Primary navigation. "New interview" starts the flow at the resume step. */
export const PRIMARY_NAV = [{ href: "/dashboard", label: "Dashboard" }] as const;
export const NEW_INTERVIEW_HREF = "/resume/upload";

export function isCurrent(pathname: string | null, href: string): boolean {
  return normalize(pathname ?? "/") === href;
}
