import type { CurrentUser } from "@/services/api/types";

/*
 * Verifying a stored token on page load. Only an HTTP 401 means the token
 * itself was rejected. Anything else -- the server unreachable, a 5xx, a
 * request cancelled by navigation -- says nothing about the token, so it is
 * kept and the check is retried until it gets a definite answer.
 */

export type SessionCheckFailure = "invalid" | "unavailable";

function statusOf(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    return error.status;
  }
  return null;
}

/** "invalid" only for a 401; every other failure leaves the session unknown, not invalid. */
export function classifySessionError(error: unknown): SessionCheckFailure {
  return statusOf(error) === 401 ? "invalid" : "unavailable";
}

/** Waits between attempts while the session can't be verified; the last one repeats. */
export const SESSION_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 30_000] as const;

export function sessionRetryDelay(attempt: number): number {
  return SESSION_RETRY_DELAYS_MS[Math.min(Math.max(attempt, 0), SESSION_RETRY_DELAYS_MS.length - 1)];
}

export interface SessionCheckOptions {
  load: () => Promise<CurrentUser>;
  onAuthenticated: (user: CurrentUser) => void;
  /** The token was rejected (401): the caller signs the user out. */
  onInvalid: () => void;
  /** An attempt failed without a verdict; another runs after `retryInMs`. */
  onUnavailable?: (error: unknown, retryInMs: number) => void;
  /** Injectable timers, for tests. */
  schedule?: (run: () => void, ms: number) => unknown;
  cancelScheduled?: (handle: unknown) => void;
}

export interface SessionCheck {
  /** Stop for good: no further attempts, and a result still in flight is ignored. */
  cancel: () => void;
  /** Try again now (for example when the browser comes back online). */
  retryNow: () => void;
}

/** Starts checking at once and keeps retrying until the session is verified or rejected. */
export function startSessionCheck(options: SessionCheckOptions): SessionCheck {
  const schedule = options.schedule ?? ((run: () => void, ms: number) => setTimeout(run, ms));
  const cancelScheduled =
    options.cancelScheduled ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let stopped = false;
  let inFlight = false;
  let attempt = 0;
  let timer: unknown = null;

  const clearTimer = () => {
    if (timer !== null) {
      cancelScheduled(timer);
      timer = null;
    }
  };

  const run = () => {
    if (stopped || inFlight) {
      return;
    }
    clearTimer();
    inFlight = true;
    options.load().then(
      (user) => {
        inFlight = false;
        if (stopped) {
          return;
        }
        stopped = true;
        options.onAuthenticated(user);
      },
      (error: unknown) => {
        inFlight = false;
        if (stopped) {
          return;
        }
        if (classifySessionError(error) === "invalid") {
          stopped = true;
          options.onInvalid();
          return;
        }
        const retryInMs = sessionRetryDelay(attempt);
        attempt += 1;
        options.onUnavailable?.(error, retryInMs);
        timer = schedule(run, retryInMs);
      }
    );
  };

  run();

  return {
    cancel: () => {
      stopped = true;
      clearTimer();
    },
    retryNow: run,
  };
}
