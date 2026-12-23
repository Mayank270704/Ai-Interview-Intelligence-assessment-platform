/**
 * Response headers for every page (applied in next.config.ts).
 *
 * The Content-Security-Policy follows Next.js's "without nonces" setup: pages are
 * statically rendered, so inline scripts are allowed by 'unsafe-inline' instead of
 * a per-request nonce. Everything else is limited to this site, plus the API
 * origin for fetch, and blob:/data: for the interviewer's audio.
 */

export type Header = { key: string; value: string };

/** The origin (scheme, host, port) of the API URL, or null if it isn't a URL. */
export function apiOrigin(apiUrl: string | undefined): string | null {
  if (!apiUrl) {
    return null;
  }
  try {
    return new URL(apiUrl).origin;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy({ apiUrl, isDev }: { apiUrl: string; isDev: boolean }): string {
  const api = apiOrigin(apiUrl);
  const directives: [string, string[]][] = [
    ["default-src", ["'self'"]],
    // React needs eval only in development, for its error overlays.
    ["script-src", ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])]],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", "blob:"]],
    ["font-src", ["'self'"]],
    // The API, plus the dev server's hot-reload socket in development.
    ["connect-src", ["'self'", ...(api ? [api] : []), ...(isDev ? ["ws:", "wss:"] : [])]],
    // Question audio plays from a blob: URL; recordings never leave as URLs.
    ["media-src", ["'self'", "blob:", "data:"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    ["frame-ancestors", ["'none'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");
}

export function securityHeaders(options: { apiUrl: string; isDev: boolean }): Header[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(options) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Microphone and camera only for this site's own interview rooms; nothing else.
    // Only features current browsers recognise: an unknown one logs a console error.
    {
      key: "Permissions-Policy",
      value: [
        "camera=(self)",
        "microphone=(self)",
        "geolocation=()",
        "payment=()",
        "usb=()",
        "accelerometer=()",
        "gyroscope=()",
        "magnetometer=()",
      ].join(", "),
    },
    // For browsers that predate frame-ancestors.
    { key: "X-Frame-Options", value: "DENY" },
  ];
}
