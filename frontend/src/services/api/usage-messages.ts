/*
 * Wording for usage-limit refusals. The API sends reset times as UTC instants;
 * they are always shown here in the visitor's own time zone.
 */

export const AI_BUSY_CODE = "ai_busy";
export const AI_PAUSED_CODE = "ai_paused";
export const NEW_WORK_CLOSED_CODE = "new_work_closed";
export const DAILY_AI_CAPACITY_CODE = "daily_ai_capacity";

export const AI_BUSY_MESSAGE = "Lots of people are interviewing right now.";

interface FormatOptions {
  locale?: string;
  /** IANA zone; defaults to the browser's own. Passed explicitly only in tests. */
  timeZone?: string;
}

function dayKey(value: Date, timeZone: string | undefined): string {
  // en-CA formats as YYYY-MM-DD, which compares as a calendar day.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
}

/** "today at 5:30 AM IST", "tomorrow at …", or "on Thu, 25 Dec at …", in local time. */
export function formatResetTime(resetAt: Date, now: Date = new Date(), options: FormatOptions = {}): string {
  const { locale, timeZone } = options;
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(resetAt);

  const resetDay = dayKey(resetAt, timeZone);
  if (resetDay === dayKey(now, timeZone)) {
    return `today at ${time}`;
  }
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  if (resetDay === dayKey(tomorrow, timeZone)) {
    return `tomorrow at ${time}`;
  }
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", day: "numeric", month: "short" }).format(
    resetAt,
  );
  return `on ${day} at ${time}`;
}

function parseInstant(value: string | undefined): Date | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export interface UsageRefusal {
  detail?: string;
  code?: string;
  reset_at?: string;
}

/** The message shown for a refused request, with any reset time in local time. */
export function usageRefusalMessage(
  refusal: UsageRefusal,
  now: Date = new Date(),
  options: FormatOptions = {},
): string | undefined {
  if (!refusal.code) {
    return undefined;
  }
  if (refusal.code === AI_BUSY_CODE) {
    return `${AI_BUSY_MESSAGE} Please try again in a few seconds.`;
  }
  const detail = refusal.detail ?? "This isn't available right now.";
  const resetAt = parseInstant(refusal.reset_at);
  if (!resetAt) {
    return detail;
  }
  const when = formatResetTime(resetAt, now, options);
  if (refusal.code === NEW_WORK_CLOSED_CODE) {
    return `${detail} New uploads and interviews reopen ${when}.`;
  }
  return `${detail} You can try again ${when}.`;
}
