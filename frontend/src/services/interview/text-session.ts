/**
 * Text interview: how to recover from a failed answer, and small input helpers.
 *
 * Recovery follows the backend's actual behaviour (api/v1/interviews.py):
 * - 502 "Could not process this answer right now": the request's transaction
 *   is rolled back, so nothing was saved. Submitting the same answer is safe.
 * - Network failure (status 0): unknown whether it was saved. Submitting again
 *   is safe either way: if it was saved, the backend answers 409 "already
 *   answered", which then leads to a reload.
 * - 409 (turn already answered, interview completed, turn not current), 404 and
 *   400: the page's view of the interview is out of date; reload it.
 * - 429 / 503 (a usage limit, busy AI, or AI paused): refused before anything
 *   was saved. The answer stays in the box; the interview can still be finished
 *   for a report on the answers so far.
 */

export type SubmitRecovery = "resubmit" | "reload";

export interface SubmitAdvice {
  recovery: SubmitRecovery;
  title: string;
  message: string;
}

/** `status` is the HTTP status of the failure (0 = network), `detail` the client's message. */
export function submitErrorAdvice(status: number | null, detail: string | null): SubmitAdvice {
  const text = (detail ?? "").toLowerCase();

  if (status === 409) {
    if (text.includes("already answered")) {
      return {
        recovery: "reload",
        title: "Your answer was already received",
        message: "Reload the interview to continue with the next question.",
      };
    }
    // Specific to the backend's "Interview has already been completed ...". A bare
    // "completed" would also match the client's generic 409 fallback, "The
    // request could not be completed.", which means nothing of the kind.
    if (text.includes("already been completed")) {
      return {
        recovery: "reload",
        title: "This interview has already ended",
        message: "It can't take new answers. Reload to see it and open your results.",
      };
    }
    return {
      recovery: "reload",
      title: "This question is no longer current",
      message: "Reload the interview to pick up where it is now.",
    };
  }
  if (status === 404 || status === 400) {
    return {
      recovery: "reload",
      title: "The interview couldn't be found",
      message: "Reload the interview. If it still can't be found, start a new one from your dashboard.",
    };
  }
  if (status === 502) {
    return {
      recovery: "resubmit",
      title: "Your answer wasn't processed",
      message: "The interviewer couldn't process it right now, and nothing was saved. Your answer is still here; submit it again.",
    };
  }
  if (status === 429 || status === 503) {
    return {
      recovery: "resubmit",
      title: "Your answer wasn't sent",
      message: `${detail ?? "The AI service can't take answers right now."} Your answer is still here. You can also finish the interview now to get a report on the answers so far.`,
    };
  }
  if (status === 0) {
    return {
      recovery: "resubmit",
      title: "The connection dropped",
      message:
        "We couldn't confirm your answer was received. Submit it again: if it already arrived, you'll be told and can continue.",
    };
  }
  return {
    recovery: "resubmit",
    title: "Your answer wasn't submitted",
    message: detail ? `${detail} Your answer is still here.` : "Your answer is still here; submit it again.",
  };
}

/** Ctrl+Enter (Windows, Linux) or Cmd+Enter (macOS); never while an IME is composing. */
export function isSubmitShortcut(event: { key: string; ctrlKey: boolean; metaKey: boolean; isComposing?: boolean }): boolean {
  return event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing;
}

/** The server refuses longer answers (backend app/core/input_limits.py). */
export const MAX_ANSWER_CHARS = 8_000;

/** "1,234 / 8,000 characters" once an answer is near the limit, else null. */
export function answerLengthNote(text: string, limit = MAX_ANSWER_CHARS): string | null {
  if (text.length < limit * 0.9) {
    return null;
  }
  return `${text.length.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")} characters`;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}
