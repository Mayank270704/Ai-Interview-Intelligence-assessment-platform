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

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}
