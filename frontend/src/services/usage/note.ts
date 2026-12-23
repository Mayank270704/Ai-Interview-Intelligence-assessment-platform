/*
 * The one line shown above an upload or a new interview about today's limits.
 * Reset times are shown in the visitor's own time zone.
 */
import type { UsageStatus } from "@/services/api/types";

import { formatResetTime } from "../api/usage-messages.ts";

export type UsageKind = "interviews" | "uploads";

export interface UsageNoteText {
  /** "blocked" means the action will be refused; "info" is a reminder. */
  tone: "blocked" | "info";
  text: string;
}

interface FormatOptions {
  locale?: string;
  timeZone?: string;
}

export function usageNote(
  status: UsageStatus,
  kind: UsageKind,
  now: Date = new Date(),
  options: FormatOptions = {},
): UsageNoteText | null {
  if (!status.ai_enabled) {
    return {
      tone: "blocked",
      text: "AI features are paused on this site right now. You can still open your past results and the sample interview.",
    };
  }
  if (!status.limits_enabled) {
    return null;
  }
  if (!status.new_work_open) {
    const when = formatResetTime(new Date(status.ai_reset_at), now, options);
    return {
      tone: "blocked",
      text: `New uploads and interviews are paused for today so that interviews already in progress can finish. They reopen ${when}.`,
    };
  }
  const used = kind === "interviews" ? status.interviews_used : status.uploads_used;
  const limit = kind === "interviews" ? status.interviews_limit : status.uploads_limit;
  const noun = kind === "interviews" ? "interview" : "resume upload";
  const left = Math.max(limit - used, 0);
  if (left === 0) {
    const when = formatResetTime(new Date(status.user_reset_at), now, options);
    return {
      tone: "blocked",
      text: `You've used today's ${limit} ${noun}${limit === 1 ? "" : "s"}. You can ${kind === "interviews" ? "start another" : "upload again"} ${when}.`,
    };
  }
  return { tone: "info", text: `${left} of ${limit} ${noun}${limit === 1 ? "" : "s"} left today.` };
}
