/**
 * Telling a visitor that the server is starting up.
 *
 * The hosted backend sleeps after a quiet spell, and its first request then takes
 * up to a minute. A health check is sent when the app opens; if it hasn't answered
 * within SLOW_AFTER_MS, a banner explains the wait. Failed checks are retried
 * until GIVE_UP_AFTER_MS, since a waking server can refuse a request or two.
 */

export type ServerState = "checking" | "slow" | "ready" | "unreachable";

export const SLOW_AFTER_MS = 3000;
export const RETRY_EVERY_MS = 5000;
export const GIVE_UP_AFTER_MS = 90_000;

export interface WakeDeps {
  /** Resolves true when the server answered healthy. Never rejects. */
  ping: () => Promise<boolean>;
  now: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/** Starts checking; returns a function that stops it. */
export function watchServerStart(deps: WakeDeps, onState: (state: ServerState) => void): () => void {
  const started = deps.now();
  let stopped = false;
  let settled = false;
  let retry: unknown = null;

  const slowTimer = deps.setTimer(() => {
    if (!stopped && !settled) {
      onState("slow");
    }
  }, SLOW_AFTER_MS);

  const attempt = async () => {
    const healthy = await deps.ping();
    if (stopped) {
      return;
    }
    if (healthy) {
      settled = true;
      deps.clearTimer(slowTimer);
      onState("ready");
      return;
    }
    if (deps.now() - started >= GIVE_UP_AFTER_MS) {
      settled = true;
      deps.clearTimer(slowTimer);
      onState("unreachable");
      return;
    }
    retry = deps.setTimer(() => void attempt(), RETRY_EVERY_MS);
  };

  onState("checking");
  void attempt();

  return () => {
    stopped = true;
    deps.clearTimer(slowTimer);
    if (retry !== null) {
      deps.clearTimer(retry);
    }
  };
}

/** The health route sits next to the API routes: <base>/health. */
export function healthUrl(apiBaseUrl: string): string {
  return `${apiBaseUrl.replace(/\/+$/, "")}/health`;
}

export const SERVER_SLOW_MESSAGE =
  "The server is starting up. It sleeps when nobody has used it for a while, and waking takes up to a minute. " +
  "You can keep reading; anything you send goes through once it's ready.";

export const SERVER_UNREACHABLE_MESSAGE =
  "We can't reach the server right now. Check your connection, or try again in a minute.";
