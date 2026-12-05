import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { apiRequest, getAccessToken, setAccessToken } from "../api/client.ts";
import type { CurrentUser } from "../api/types.ts";
import {
  SESSION_RETRY_DELAYS_MS,
  classifySessionError,
  sessionRetryDelay,
  startSessionCheck,
} from "./session.ts";

const USER: CurrentUser = { id: "u1", email: "alex@example.com" };

/** Shaped like the API client's ApiError: an Error with a numeric status. */
function apiError(status: number): Error & { status: number } {
  return Object.assign(new Error("client message"), { status });
}

/** Lets pending promise callbacks run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A fake timer: records what was scheduled, and runs it on demand. */
function fakeTimers() {
  const pending: { run: () => void; ms: number; cancelled: boolean }[] = [];
  return {
    pending,
    schedule: (run: () => void, ms: number) => {
      const entry = { run, ms, cancelled: false };
      pending.push(entry);
      return entry;
    },
    cancelScheduled: (handle: unknown) => {
      (handle as { cancelled: boolean }).cancelled = true;
    },
    /** Runs the latest timer that is still live. */
    fire: () => {
      const entry = [...pending].reverse().find((e) => !e.cancelled);
      assert.ok(entry, "expected a scheduled retry");
      entry.cancelled = true;
      entry.run();
    },
    live: () => pending.filter((e) => !e.cancelled).length,
  };
}

/** Records every callback the check makes. */
function recorder() {
  const events: string[] = [];
  return {
    events,
    onAuthenticated: (user: CurrentUser) => events.push(`authenticated:${user.id}`),
    onInvalid: () => events.push("invalid"),
    onUnavailable: (_error: unknown, ms: number) => events.push(`unavailable:${ms}`),
  };
}

/** load() that answers from a queue: a CurrentUser resolves, anything else rejects. */
function queuedLoad(results: (CurrentUser | Error)[]) {
  let calls = 0;
  const load = () => {
    const next = results[Math.min(calls, results.length - 1)];
    calls += 1;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { load, calls: () => calls };
}

/* --- Classification ----------------------------------------------------------- */

test("only a 401 marks the session invalid", () => {
  assert.equal(classifySessionError(apiError(401)), "invalid");
  for (const status of [0, 400, 403, 404, 429, 500, 502, 503]) {
    assert.equal(classifySessionError(apiError(status)), "unavailable", `status ${status}`);
  }
  // Errors without an HTTP status are never treated as a rejected token.
  assert.equal(classifySessionError(new TypeError("Failed to fetch")), "unavailable");
  assert.equal(classifySessionError(new DOMException("The operation was aborted.", "AbortError")), "unavailable");
  assert.equal(classifySessionError(undefined), "unavailable");
});

test("retry delays back off, then hold at the last value", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 9].map(sessionRetryDelay),
    [2_000, 5_000, 10_000, 30_000, 30_000, 30_000]
  );
  assert.equal(SESSION_RETRY_DELAYS_MS.at(-1), 30_000);
});

/* --- The check itself ---------------------------------------------------------- */

test("a successful check authenticates once and schedules nothing", async () => {
  const timers = fakeTimers();
  const r = recorder();
  const { load, calls } = queuedLoad([USER]);
  startSessionCheck({ load, ...r, schedule: timers.schedule, cancelScheduled: timers.cancelScheduled });
  await settle();
  assert.deepEqual(r.events, ["authenticated:u1"]);
  assert.equal(calls(), 1);
  assert.equal(timers.live(), 0);
});

test("a 401 signs out once and stops", async () => {
  const timers = fakeTimers();
  const r = recorder();
  startSessionCheck({ load: queuedLoad([apiError(401)]).load, ...r, ...timers });
  await settle();
  assert.deepEqual(r.events, ["invalid"]);
  assert.equal(timers.live(), 0);
});

for (const [name, error] of [
  ["a network failure", apiError(0)],
  ["an HTTP 500", apiError(500)],
  ["an HTTP 502", apiError(502)],
  ["an HTTP 503", apiError(503)],
  ["an aborted request", new DOMException("The operation was aborted.", "AbortError")],
] as const) {
  test(`${name} keeps the session unknown and schedules a retry`, async () => {
    const timers = fakeTimers();
    const r = recorder();
    startSessionCheck({ load: queuedLoad([error]).load, ...r, ...timers });
    await settle();
    assert.deepEqual(r.events, ["unavailable:2000"]);
    assert.equal(timers.live(), 1);
    assert.equal(timers.pending[0].ms, 2_000);
  });
}

test("recovers after temporary failures, backing off between attempts", async () => {
  const timers = fakeTimers();
  const r = recorder();
  const { load, calls } = queuedLoad([apiError(0), apiError(503), apiError(500), USER]);
  startSessionCheck({ load, ...r, ...timers });
  await settle();
  timers.fire();
  await settle();
  timers.fire();
  await settle();
  timers.fire();
  await settle();
  assert.deepEqual(r.events, ["unavailable:2000", "unavailable:5000", "unavailable:10000", "authenticated:u1"]);
  assert.equal(calls(), 4);
  assert.equal(timers.live(), 0);
});

test("a token that expires during an outage is still signed out", async () => {
  const timers = fakeTimers();
  const r = recorder();
  startSessionCheck({ load: queuedLoad([apiError(0), apiError(401)]).load, ...r, ...timers });
  await settle();
  timers.fire();
  await settle();
  assert.deepEqual(r.events, ["unavailable:2000", "invalid"]);
  assert.equal(timers.live(), 0);
});

test("cancelling ignores a result still in flight and stops retries", async () => {
  for (const outcome of [USER, apiError(401), apiError(0)]) {
    const timers = fakeTimers();
    const r = recorder();
    let finish: (() => void) | undefined;
    const load = () =>
      new Promise<CurrentUser>((resolve, reject) => {
        finish = () => (outcome instanceof Error ? reject(outcome) : resolve(outcome));
      });
    const check = startSessionCheck({ load, ...r, ...timers });
    check.cancel();
    finish?.();
    await settle();
    assert.deepEqual(r.events, [], `outcome ${outcome instanceof Error ? outcome.status : "user"}`);
    assert.equal(timers.live(), 0);
  }
});

test("cancelling while a retry is waiting clears the timer", async () => {
  const timers = fakeTimers();
  const r = recorder();
  const { load, calls } = queuedLoad([apiError(0), USER]);
  const check = startSessionCheck({ load, ...r, ...timers });
  await settle();
  assert.equal(timers.live(), 1);
  check.cancel();
  assert.equal(timers.live(), 0);
  check.retryNow();
  await settle();
  assert.equal(calls(), 1);
  assert.deepEqual(r.events, ["unavailable:2000"]);
});

test("retryNow runs at once, replaces the waiting timer, and never overlaps an attempt", async () => {
  const timers = fakeTimers();
  const r = recorder();
  const { load, calls } = queuedLoad([apiError(0), USER]);
  const check = startSessionCheck({ load, ...r, ...timers });
  check.retryNow(); // first attempt still in flight: ignored
  await settle();
  assert.equal(calls(), 1);
  check.retryNow(); // e.g. the browser came back online
  await settle();
  assert.equal(calls(), 2);
  assert.deepEqual(r.events, ["unavailable:2000", "authenticated:u1"]);
  assert.equal(timers.live(), 0);
});

/* --- Through the real API client: what happens to the stored token ------------ */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setAccessToken(null);
});

/** Runs one session check through apiRequest("/auth/me"), as AuthContext does. */
async function checkThroughClient(fetchImpl: () => Promise<Response>) {
  globalThis.fetch = fetchImpl as typeof fetch;
  setAccessToken("stored-token");
  const timers = fakeTimers();
  const r = recorder();
  startSessionCheck({
    load: () => apiRequest<CurrentUser>("/auth/me"),
    ...r,
    ...timers,
  });
  await settle();
  await settle();
  return { events: r.events, token: getAccessToken() };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("client: a valid token authenticates and stays stored", async () => {
  const result = await checkThroughClient(async () => json(200, USER));
  assert.deepEqual(result, { events: ["authenticated:u1"], token: "stored-token" });
});

test("client: a 401 clears the stored token", async () => {
  const result = await checkThroughClient(async () => json(401, { detail: "Invalid or expired credentials" }));
  assert.deepEqual(result, { events: ["invalid"], token: null });
});

test("client: a network failure keeps the stored token", async () => {
  const result = await checkThroughClient(() => Promise.reject(new TypeError("Failed to fetch")));
  assert.deepEqual(result, { events: ["unavailable:2000"], token: "stored-token" });
});

test("client: an HTTP 500 keeps the stored token", async () => {
  const result = await checkThroughClient(async () => json(500, { detail: "boom" }));
  assert.deepEqual(result, { events: ["unavailable:2000"], token: "stored-token" });
});

test("client: an aborted request keeps the stored token", async () => {
  const result = await checkThroughClient(() =>
    Promise.reject(new DOMException("The operation was aborted.", "AbortError"))
  );
  assert.deepEqual(result, { events: ["unavailable:2000"], token: "stored-token" });
});

test("client: recovers on retry once the server answers", async () => {
  let call = 0;
  globalThis.fetch = (async () => {
    call += 1;
    if (call === 1) {
      throw new TypeError("Failed to fetch");
    }
    return json(200, USER);
  }) as typeof fetch;
  setAccessToken("stored-token");
  const timers = fakeTimers();
  const r = recorder();
  startSessionCheck({ load: () => apiRequest<CurrentUser>("/auth/me"), ...r, ...timers });
  await settle();
  assert.equal(getAccessToken(), "stored-token");
  timers.fire();
  await settle();
  await settle();
  assert.deepEqual(r.events, ["unavailable:2000", "authenticated:u1"]);
  assert.equal(getAccessToken(), "stored-token");
});
