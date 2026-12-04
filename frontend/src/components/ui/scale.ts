/**
 * Clamp a 0-100 score and round it, so a malformed or out-of-range value from
 * the API can never overflow a scale's track or print as "78.4999".
 */
export function normalizeScore(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(Math.min(100, Math.max(0, value)));
}
