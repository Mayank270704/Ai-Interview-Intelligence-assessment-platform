import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import {
  ApiError,
  apiBaseUrl,
  apiRequest,
  busyRetryPolicy,
  getAccessToken,
  onAiBusy,
  setAccessToken,
  setUnauthorizedHandler,
} from "./client.ts";

/*
 * The client's token handling, run in Node: no window, so the token lives in
 * memory only (the localStorage branch isn't exercised here).
 */

interface SentRequest {
  url: string;
  method: string;
  authorization: string | null;
  headers: Headers;
}

const realFetch = globalThis.fetch;
const realConsole = { log: console.log, warn: console.warn, error: console.error, info: console.info };
let sent: SentRequest[];
let handlerCalls: number;
let consoleOutput: string[];

beforeEach(() => {
  sent = [];
  handlerCalls = 0;
  consoleOutput = [];
  setAccessToken(null);
  setUnauthorizedHandler(() => {
    handlerCalls += 1;
  });
  // Any console output is captured so tests can prove no token is printed.
  for (const method of ["log", "warn", "error", "info"] as const) {
    console[method] = (...args: unknown[]) => {
      consoleOutput.push(args.map(String).join(" "));
    };
  }
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(console, realConsole);
  setUnauthorizedHandler(null);
  setAccessToken(null);
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** fetch that records each request and answers with `respond`. */
function stubFetch(respond: (request: SentRequest) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const request: SentRequest = {
      url: String(input),
      method: init?.method ?? "GET",
      authorization: headers.get("Authorization"),
      headers,
    };
    sent.push(request);
    return respond(request);
  }) as typeof fetch;
}

/** fetch whose responses are released by the test, one per request, in any order. */
function deferredFetch() {
  const waiting: ((response: Response) => void)[] = [];
  stubFetch(() => new Promise<Response>((resolve) => waiting.push(resolve)));
  return {
    release: (index: number, response: Response) => waiting[index](response),
    count: () => waiting.length,
  };
}

const EXPIRED = { detail: "Invalid or expired credentials" };

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ApiError, "expected an ApiError");
    return error;
  }
  assert.fail("expected the request to fail");
}

/* --- The stale-401 race ------------------------------------------------------ */

test("a normal 401 clears the token it was sent with and notifies once", async () => {
  setAccessToken("old-token");
  stubFetch(() => json(401, EXPIRED));
  const error = await rejection(apiRequest("/interviews/i1"));
  assert.equal(error.status, 401);
  assert.equal(error.message, "Your session has expired. Please sign in again.");
  assert.equal(sent[0].authorization, "Bearer old-token");
  assert.equal(getAccessToken(), null);
  assert.equal(handlerCalls, 1);
});

test("a 401 for an old request, arriving after a new sign-in, keeps the new token", async () => {
  setAccessToken("old-token");
  const server = deferredFetch();
  const pending = apiRequest("/auth/me");
  await Promise.resolve();
  assert.equal(server.count(), 1);
  assert.equal(sent[0].authorization, "Bearer old-token");

  setAccessToken("new-token"); // the sign-in completed while the request was in flight
  server.release(0, json(401, EXPIRED));

  const error = await rejection(pending);
  assert.equal(error.status, 401, "the caller still sees the 401");
  assert.equal(getAccessToken(), "new-token");
});

test("a stale 401 does not invoke the unauthorized handler", async () => {
  setAccessToken("old-token");
  const server = deferredFetch();
  const pending = apiRequest("/interviews/i1");
  await Promise.resolve();
  setAccessToken("new-token");
  server.release(0, json(401, EXPIRED));
  await rejection(pending);
  assert.equal(handlerCalls, 0);
});

test("concurrent requests with the same old token don't invalidate a newer token", async () => {
  setAccessToken("old-token");
  const server = deferredFetch();
  const first = apiRequest("/auth/me");
  const second = apiRequest("/interviews/i1");
  const third = apiRequest("/interviews/i1/assessment");
  await Promise.resolve();
  assert.equal(server.count(), 3);
  assert.ok(sent.every((request) => request.authorization === "Bearer old-token"));

  setAccessToken("new-token");
  // Responses arrive out of order.
  server.release(2, json(401, EXPIRED));
  server.release(0, json(401, EXPIRED));
  server.release(1, json(401, EXPIRED));

  const errors = await Promise.all([first, second, third].map(rejection));
  assert.deepEqual(
    errors.map((error) => error.status),
    [401, 401, 401]
  );
  assert.equal(getAccessToken(), "new-token");
  assert.equal(handlerCalls, 0);
});

test("concurrent 401s for the current token clear it and notify only once", async () => {
  setAccessToken("old-token");
  const server = deferredFetch();
  const requests = [apiRequest("/auth/me"), apiRequest("/interviews/i1")];
  await Promise.resolve();
  server.release(0, json(401, EXPIRED));
  server.release(1, json(401, EXPIRED));
  const errors = await Promise.all(requests.map(rejection));
  assert.deepEqual(
    errors.map((error) => error.status),
    [401, 401]
  );
  assert.equal(getAccessToken(), null);
  assert.equal(handlerCalls, 1, "the second 401 finds the token already cleared");
});

test("a newer token survives even when an old request is answered after the sign-in request", async () => {
  // The old session check is answered 401 only after the new token is in place,
  // and a request made with the new token then succeeds.
  setAccessToken("old-token");
  const server = deferredFetch();
  const stale = apiRequest("/auth/me");
  await Promise.resolve();
  setAccessToken("new-token");
  const fresh = apiRequest<{ id: string }>("/auth/me");
  await Promise.resolve();
  assert.equal(sent[1].authorization, "Bearer new-token");
  server.release(1, json(200, { id: "u1" }));
  server.release(0, json(401, EXPIRED));
  assert.deepEqual(await fresh, { id: "u1" });
  await rejection(stale);
  assert.equal(getAccessToken(), "new-token");
  assert.equal(handlerCalls, 0);
});

/* --- Existing behaviour, unchanged ------------------------------------------ */

test("requests go to the API base URL with the stored token as a bearer header", async () => {
  setAccessToken("stored-token");
  stubFetch(() => json(200, { ok: true }));
  const body = await apiRequest<{ ok: boolean }>("/interviews/i1", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  assert.deepEqual(body, { ok: true });
  assert.equal(sent[0].url, `${apiBaseUrl}/interviews/i1`);
  assert.equal(sent[0].method, "POST");
  assert.equal(sent[0].authorization, "Bearer stored-token");
  assert.equal(sent[0].headers.get("Content-Type"), "application/json");
});

test("without a token no Authorization header is sent, and an explicit one is not overridden", async () => {
  stubFetch(() => json(200, {}));
  await apiRequest("/health");
  assert.equal(sent[0].authorization, null);

  setAccessToken("stored-token");
  await apiRequest("/health", { headers: { Authorization: "Bearer explicit" } });
  assert.equal(sent[1].authorization, "Bearer explicit");
});

test("a 204 resolves to undefined", async () => {
  setAccessToken("stored-token");
  stubFetch(() => new Response(null, { status: 204 }));
  assert.equal(await apiRequest("/auth/logout", { method: "POST" }), undefined);
});

test("a 401 from the credential endpoints is a bad password, not an expired session", async () => {
  for (const path of ["/auth/login", "/auth/signup"]) {
    setAccessToken("stored-token");
    stubFetch(() => json(401, { detail: "Invalid login credentials" }));
    const error = await rejection(apiRequest(path, { method: "POST" }));
    assert.equal(error.status, 401);
    assert.equal(getAccessToken(), "stored-token", path);
  }
  assert.equal(handlerCalls, 0);
});

test("a 401 with no token stored still notifies, as before", async () => {
  stubFetch(() => json(401, { detail: "Authentication required" }));
  const error = await rejection(apiRequest("/interviews/i1"));
  assert.equal(error.status, 401);
  assert.equal(getAccessToken(), null);
  assert.equal(handlerCalls, 1);
});

test("other failures keep the token and map to the same messages", async () => {
  const cases: [number, unknown, string][] = [
    [403, {}, "You don't have access to this."],
    [404, { detail: "Interview not found" }, "Interview not found"],
    [409, {}, "The request could not be completed."],
    [422, { detail: "x" }, "We couldn't process that file or request. Please check it and try again."],
    [500, { detail: "x" }, "Something went wrong on our end. Please try again in a moment."],
    [502, { detail: "x" }, "The AI service didn't respond in time. Please try again in a moment."],
    [503, { detail: "Database is unavailable" }, "Database is unavailable"],
  ];
  for (const [status, body, message] of cases) {
    setAccessToken("stored-token");
    stubFetch(() => json(status, body));
    const error = await rejection(apiRequest("/interviews/i1"));
    assert.equal(error.status, status);
    assert.equal(error.message, message, `status ${status}`);
    assert.equal(getAccessToken(), "stored-token", `status ${status}`);
  }
  assert.equal(handlerCalls, 0);
});

test("a network failure becomes status 0 and keeps the token", async () => {
  setAccessToken("stored-token");
  globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
  const error = await rejection(apiRequest("/auth/me"));
  assert.equal(error.status, 0);
  assert.equal(error.message, "Unable to reach the server. Please check your connection and try again.");
  assert.equal(getAccessToken(), "stored-token");
  assert.equal(handlerCalls, 0);
});

test("no token is ever written to the console", async () => {
  setAccessToken("secret-old-token");
  const server = deferredFetch();
  const pending = apiRequest("/auth/me");
  await Promise.resolve();
  setAccessToken("secret-new-token");
  server.release(0, json(401, EXPIRED));
  await rejection(pending);
  stubFetch(() => json(401, EXPIRED));
  await rejection(apiRequest("/auth/me"));
  assert.ok(
    consoleOutput.every((line) => !line.includes("secret-")),
    "a token appeared in console output"
  );
});

/* --- Usage refusals ------------------------------------------------------------ */

test("a usage refusal keeps its code and reset time and says when to come back", async () => {
  setAccessToken("stored-token");
  stubFetch(() =>
    json(429, {
      detail: "You've uploaded 5 resumes today, the daily limit.",
      code: "daily_uploads_limit",
      reset_at: "2026-12-24T00:00:00Z",
    }),
  );
  const error = await rejection(apiRequest("/resumes/upload", { method: "POST" }));
  assert.equal(error.status, 429);
  assert.equal(error.code, "daily_uploads_limit");
  assert.equal(error.resetAt, "2026-12-24T00:00:00Z");
  assert.match(error.message, /^You've uploaded 5 resumes today, the daily limit\. You can try again /);
  assert.equal(sent.length, 1, "a daily limit is not retried");
});

test("a busy refusal is retried quietly, telling listeners while it waits", async () => {
  const realSleep = busyRetryPolicy.sleep;
  const waits: number[] = [];
  busyRetryPolicy.sleep = async (ms) => {
    waits.push(ms);
  };
  const events: boolean[] = [];
  const stop = onAiBusy((waiting) => events.push(waiting));
  try {
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify({ detail: "busy", code: "ai_busy" }), {
            status: 429,
            headers: { "Content-Type": "application/json", "Retry-After": "4" },
          })
        : json(200, { ok: true });
    });

    assert.deepEqual(await apiRequest("/interviews/i1/answers", { method: "POST" }), { ok: true });
    assert.equal(sent.length, 2);
    assert.deepEqual(waits, [4000]);
    assert.deepEqual(events, [true, false]);
  } finally {
    stop();
    busyRetryPolicy.sleep = realSleep;
  }
});

test("a queue that stays busy is reported as busy after the retries", async () => {
  const realSleep = busyRetryPolicy.sleep;
  busyRetryPolicy.sleep = async () => {};
  try {
    stubFetch(() => json(429, { detail: "busy", code: "ai_busy" }));
    const error = await rejection(apiRequest("/interviews", { method: "POST" }));
    assert.equal(sent.length, 1 + busyRetryPolicy.retries);
    assert.equal(error.code, "ai_busy");
    assert.equal(error.message, "Lots of people are interviewing right now. Please try again in a few seconds.");
  } finally {
    busyRetryPolicy.sleep = realSleep;
  }
});

test("a 422 for an input over a size limit shows the server's reason; other 422s stay generic", async () => {
  const limit = "An answer can be at most 8,000 characters; this one has 9,000.";
  stubFetch(() => json(422, { detail: limit, code: "input_limit" }));
  const refused = await rejection(apiRequest("/interviews/i1/answers"));
  assert.equal(refused.status, 422);
  assert.equal(refused.message, limit);

  stubFetch(() => json(413, { detail: "This request is too large: the limit is 256 KB.", code: "input_limit" }));
  assert.equal((await rejection(apiRequest("/interviews"))).message, "This request is too large: the limit is 256 KB.");

  stubFetch(() => json(422, { detail: [{ loc: ["body"], msg: "Field required" }] }));
  assert.equal(
    (await rejection(apiRequest("/interviews"))).message,
    "We couldn't process that file or request. Please check it and try again.",
  );
});
