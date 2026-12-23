import { AI_BUSY_CODE, usageRefusalMessage, type UsageRefusal } from "./usage-messages.ts";

export const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";

const TOKEN_STORAGE_KEY = "aii.access_token";

let accessToken: string | null = null;

export class ApiError extends Error {
  status: number;
  /** Machine-readable reason for a usage refusal (e.g. "daily_interviews_limit"). */
  code?: string;
  /** When a usage limit resets, as sent by the API (a UTC instant). */
  resetAt?: string;

  constructor(status: number, message: string, details: { code?: string; resetAt?: string } = {}) {
    super(message);
    this.status = status;
    this.code = details.code;
    this.resetAt = details.resetAt;
  }
}

/*
 * When Gemini's per-minute allowance is full the API queues the request briefly and,
 * if it is still full, answers 429 "ai_busy". The client then waits and tries again
 * by itself, telling any listener so the page can say what is happening, and only
 * reports a failure if the queue stays full. A refused request changed nothing on
 * the server, so sending it again is safe.
 */
export const busyRetryPolicy = {
  retries: 2,
  maxWaitMs: 15_000,
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

type BusyListener = (waiting: boolean) => void;
const busyListeners = new Set<BusyListener>();

/** Be told when a request starts and stops waiting for AI capacity. Returns an unsubscribe. */
export function onAiBusy(listener: BusyListener): () => void {
  busyListeners.add(listener);
  return () => {
    busyListeners.delete(listener);
  };
}

function notifyBusy(waiting: boolean): void {
  for (const listener of busyListeners) {
    listener(waiting);
  }
}

function busyWaitMs(response: Response, body: ErrorBody): number {
  const header = Number(response.headers.get("Retry-After"));
  let seconds = Number.isFinite(header) && header > 0 ? header : 0;
  if (!seconds && body.reset_at) {
    seconds = (new Date(body.reset_at).getTime() - Date.now()) / 1000;
  }
  return Math.min(Math.max(seconds, 2) * 1000, busyRetryPolicy.maxWaitMs);
}

/** Store the bearer token used for every subsequent request (and across reloads). */
export function setAccessToken(token: string | null): void {
  accessToken = token;
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the in-memory
    // token still works for the current page.
  }
}

let unauthorizedHandler: (() => void) | null = null;

/**
 * Register what should happen when the API rejects a stored token mid-session.
 * Without this a session that expired while the tab was open keeps rendering as
 * signed in, and every request fails with an error the user cannot act on.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/** The credential endpoints answer 401 for bad credentials, not an expired session. */
function isCredentialEndpoint(path: string): boolean {
  return path.startsWith("/auth/login") || path.startsWith("/auth/signup");
}

export function getAccessToken(): string | null {
  if (accessToken !== null) {
    return accessToken;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    accessToken = window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    accessToken = null;
  }
  return accessToken;
}

/** A field, list or request over the server's size limits; its detail says which. */
export const INPUT_LIMIT_CODE = "input_limit";

function friendlyMessage(status: number, detail: string | undefined, body: ErrorBody = {}): string {
  if (body.code === INPUT_LIMIT_CODE && detail) {
    return detail;
  }
  const usage = usageRefusalMessage(body);
  if (usage && (status === 429 || status === 503)) {
    return usage;
  }
  switch (status) {
    case 401:
      return "Your session has expired. Please sign in again.";
    case 403:
      return "You don't have access to this.";
    case 404:
    case 409:
    case 413:
    case 415:
    case 429:
      return detail ?? "The request could not be completed.";
    case 422:
      return "We couldn't process that file or request. Please check it and try again.";
    case 502:
      return "The AI service didn't respond in time. Please try again in a moment.";
    case 503:
      // A 503 is a server that is not configured or a database that is down --
      // retrying immediately will fail the same way, so don't invite it.
      return detail ?? "This feature is temporarily unavailable. Please try again later.";
    default:
      return "Something went wrong on our end. Please try again in a moment.";
  }
}

type ErrorBody = UsageRefusal;

async function readErrorBody(response: Response): Promise<ErrorBody> {
  try {
    const body = await response.json();
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    return { detail: text(body?.detail), code: text(body?.code), reset_at: text(body?.reset_at) };
  } catch {
    return {};
  }
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const token = getAccessToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let response: Response;
  let body: ErrorBody = {};
  let waiting = false;
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await fetch(`${apiBaseUrl}${path}`, { ...init, headers });
      } catch {
        throw new ApiError(0, "Unable to reach the server. Please check your connection and try again.");
      }
      if (response.ok) {
        break;
      }
      body = await readErrorBody(response);
      if (response.status !== 429 || body.code !== AI_BUSY_CODE || attempt >= busyRetryPolicy.retries) {
        break;
      }
      if (!waiting) {
        waiting = true;
        notifyBusy(true);
      }
      await busyRetryPolicy.sleep(busyWaitMs(response, body));
    }
  } finally {
    if (waiting) {
      notifyBusy(false);
    }
  }

  if (!response.ok) {
    const detail = body.detail;
    // Only the token this request was sent with was rejected. If it has been
    // replaced while the request was in flight (a sign-in, or an earlier 401
    // that already cleared it), the current session is left alone.
    if (response.status === 401 && !isCredentialEndpoint(path) && getAccessToken() === token) {
      setAccessToken(null);
      unauthorizedHandler?.();
    }
    throw new ApiError(response.status, friendlyMessage(response.status, detail, body), {
      code: body.code,
      resetAt: body.reset_at,
    });
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}
