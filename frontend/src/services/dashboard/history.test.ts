import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { ApiError, apiBaseUrl, setAccessToken } from "../api/client.ts";
import {
  HISTORY_LIMIT,
  HistoryFormatError,
  type InterviewHistory,
  fetchInterviewHistory,
  parseInterviewHistory,
} from "./history.ts";

/*
 * The dashboard's interview history: GET /interviews?limit=50 through the
 * shared API client, validated strictly against the backend contract. Nothing
 * malformed is repaired or defaulted; it is rejected with HistoryFormatError.
 */

type Json = Record<string, unknown>;

function assessment(overrides: Json = {}): Json {
  return {
    overall_score: 72,
    technical_knowledge: 77,
    knowledge_depth: 53,
    problem_solving: 75,
    communication: 86,
    resume_claim_accuracy: 75,
    turns_assessed: 4,
    created_at: "2026-12-05T11:37:24Z",
    ...overrides,
  };
}

function item(overrides: Json = {}): Json {
  return {
    id: "6f1c2e9a-0b7d-4c1e-9a55-2d7e8f3b1c40",
    objective: "Senior Backend Engineer",
    difficulty: "medium",
    status: "completed",
    created_at: "2026-12-05T10:56:12Z",
    resume_id: "a3d94e2b-7c1a-4d5e-8f60-2b9c1d7e4f22",
    candidate_id: "c71e5a90-4b3f-4f0e-9d0a-1f6b2c8e7a11",
    answered_count: 4,
    last_activity_at: "2026-12-05T11:37:24Z",
    assessment: assessment(),
    ...overrides,
  };
}

function body(overrides: Json = {}): Json {
  return {
    items: [
      item(),
      item({
        id: "0b44d1e7-93a2-4b6c-a8f1-7e2d5c9b3a55",
        objective: "Data Engineer",
        difficulty: "easy",
        status: "in_progress",
        created_at: "2026-12-03T10:56:12.481000Z",
        resume_id: null,
        answered_count: 0,
        last_activity_at: "2026-12-03T10:56:18+00:00",
        assessment: null,
      }),
    ],
    limit: 50,
    counts: { total: 2, created: 0, in_progress: 1, completed: 1, other: 0 },
    ...overrides,
  };
}

/** The body with one change applied to a deep copy. */
function mutated(change: (copy: Json) => void, base: Json = body()): Json {
  const copy = structuredClone(base);
  change(copy);
  return copy;
}

const firstItem = (copy: Json) => (copy.items as Json[])[0];
const firstAssessment = (copy: Json) => firstItem(copy).assessment as Json;
const counts = (copy: Json) => copy.counts as Json;

function rejects(value: unknown, path: string, message?: string) {
  assert.throws(
    () => parseInterviewHistory(value),
    (error: unknown) => {
      assert.ok(error instanceof HistoryFormatError, `expected HistoryFormatError, got ${String(error)}`);
      assert.equal(error.path, path, message ?? path);
      return true;
    },
    message ?? path
  );
}

/* --- A valid response ----------------------------------------------------------- */

test("a valid response is returned with exactly the contract's fields", () => {
  const parsed: InterviewHistory = parseInterviewHistory(body());

  assert.deepEqual(parsed, {
    items: [
      {
        id: "6f1c2e9a-0b7d-4c1e-9a55-2d7e8f3b1c40",
        objective: "Senior Backend Engineer",
        difficulty: "medium",
        status: "completed",
        created_at: "2026-12-05T10:56:12Z",
        resume_id: "a3d94e2b-7c1a-4d5e-8f60-2b9c1d7e4f22",
        candidate_id: "c71e5a90-4b3f-4f0e-9d0a-1f6b2c8e7a11",
        answered_count: 4,
        last_activity_at: "2026-12-05T11:37:24Z",
        assessment: {
          overall_score: 72,
          technical_knowledge: 77,
          knowledge_depth: 53,
          problem_solving: 75,
          communication: 86,
          resume_claim_accuracy: 75,
          turns_assessed: 4,
          created_at: "2026-12-05T11:37:24Z",
        },
      },
      {
        id: "0b44d1e7-93a2-4b6c-a8f1-7e2d5c9b3a55",
        objective: "Data Engineer",
        difficulty: "easy",
        status: "in_progress",
        created_at: "2026-12-03T10:56:12.481000Z",
        resume_id: null,
        candidate_id: "c71e5a90-4b3f-4f0e-9d0a-1f6b2c8e7a11",
        answered_count: 0,
        last_activity_at: "2026-12-03T10:56:18+00:00",
        assessment: null,
      },
    ],
    limit: 50,
    counts: { total: 2, created: 0, in_progress: 1, completed: 1, other: 0 },
  });
});

test("fields outside the contract are dropped, never passed through", () => {
  const parsed = parseInterviewHistory(
    mutated((copy) => {
      copy.has_more = true;
      Object.assign(firstItem(copy), { answer: "PRIVATE ANSWER", transcript: "PRIVATE TRANSCRIPT" });
      Object.assign(firstAssessment(copy), { summary: "PRIVATE NARRATIVE", strengths: ["PRIVATE"] });
      counts(copy).archived = 0;
    })
  );

  const serialised = JSON.stringify(parsed);
  for (const leaked of ["has_more", "PRIVATE", "transcript", "summary", "strengths", "archived"]) {
    assert.equal(serialised.includes(leaked), false, leaked);
  }
  assert.deepEqual(Object.keys(parsed).sort(), ["counts", "items", "limit"]);
});

test("an empty history with zero counts is valid", () => {
  const parsed = parseInterviewHistory({
    items: [],
    limit: 50,
    counts: { total: 0, created: 0, in_progress: 0, completed: 0, other: 0 },
  });
  assert.deepEqual(parsed.items, []);
  assert.equal(parsed.counts.total, 0);
});

/* --- Statuses and nullable fields ----------------------------------------------- */

test("known statuses are kept and an unknown status string is preserved as given", () => {
  for (const status of ["created", "in_progress", "completed", "archived", "Legacy State"]) {
    const parsed = parseInterviewHistory(
      mutated((copy) => {
        firstItem(copy).status = status;
        // The second item is in progress; the first goes under its own status, or "other".
        const tally: Json = { total: 2, created: 0, in_progress: 1, completed: 0, other: 0 };
        const bucket = ["created", "in_progress", "completed"].includes(status) ? status : "other";
        tally[bucket] = (tally[bucket] as number) + 1;
        copy.counts = tally;
      })
    );
    assert.equal(parsed.items[0].status, status);
  }
});

test("a null assessment is kept as null", () => {
  const parsed = parseInterviewHistory(mutated((copy) => (firstItem(copy).assessment = null)));
  assert.equal(parsed.items[0].assessment, null);
});

test("a null resume claim accuracy and a null resume id are kept as null", () => {
  const parsed = parseInterviewHistory(
    mutated((copy) => {
      firstAssessment(copy).resume_claim_accuracy = null;
      firstItem(copy).resume_id = null;
    })
  );
  assert.equal(parsed.items[0].assessment?.resume_claim_accuracy, null);
  assert.equal(parsed.items[0].resume_id, null);
});

/* --- Missing fields --------------------------------------------------------------- */

test("every required field must be present; nothing is defaulted", () => {
  for (const key of ["items", "limit", "counts"]) {
    rejects(mutated((copy) => delete copy[key]), key);
  }
  for (const key of [
    "id", "objective", "difficulty", "status", "created_at", "resume_id", "candidate_id",
    "answered_count", "last_activity_at", "assessment",
  ]) {
    rejects(mutated((copy) => delete firstItem(copy)[key]), `items[0].${key}`);
  }
  for (const key of [
    "overall_score", "technical_knowledge", "knowledge_depth", "problem_solving", "communication",
    "resume_claim_accuracy", "turns_assessed", "created_at",
  ]) {
    rejects(mutated((copy) => delete firstAssessment(copy)[key]), `items[0].assessment.${key}`);
  }
  for (const key of ["total", "created", "in_progress", "completed", "other"]) {
    rejects(mutated((copy) => delete counts(copy)[key]), `counts.${key}`);
  }
});

/* --- Wrong types ------------------------------------------------------------------- */

test("a body that is not an object is rejected", () => {
  for (const value of [null, undefined, "history", 42, true, []]) {
    rejects(value, "$");
  }
});

test("fields of the wrong type are rejected", () => {
  const cases: [string, (copy: Json) => void][] = [
    ["items", (copy) => (copy.items = { 0: item() })],
    ["counts", (copy) => (copy.counts = [2, 0, 1, 1, 0])],
    ["items[0]", (copy) => ((copy.items as unknown[])[0] = "interview")],
    ["items[0].id", (copy) => (firstItem(copy).id = 42)],
    ["items[0].id", (copy) => (firstItem(copy).id = "")],
    ["items[0].objective", (copy) => (firstItem(copy).objective = null)],
    ["items[0].difficulty", (copy) => (firstItem(copy).difficulty = "extreme")],
    ["items[0].difficulty", (copy) => (firstItem(copy).difficulty = null)],
    ["items[0].status", (copy) => (firstItem(copy).status = 3)],
    ["items[0].status", (copy) => (firstItem(copy).status = "")],
    ["items[0].resume_id", (copy) => (firstItem(copy).resume_id = 7)],
    ["items[0].resume_id", (copy) => (firstItem(copy).resume_id = "")],
    ["items[0].candidate_id", (copy) => (firstItem(copy).candidate_id = null)],
    ["items[0].answered_count", (copy) => (firstItem(copy).answered_count = "4")],
    ["items[0].assessment", (copy) => (firstItem(copy).assessment = "assessed")],
    ["items[0].assessment", (copy) => (firstItem(copy).assessment = [])],
    ["items[0].assessment.overall_score", (copy) => (firstAssessment(copy).overall_score = "72")],
    ["items[0].assessment.resume_claim_accuracy", (copy) => (firstAssessment(copy).resume_claim_accuracy = "75")],
    ["items[0].created_at", (copy) => (firstItem(copy).created_at = 1764932172000)],
    ["limit", (copy) => (copy.limit = "50")],
    ["counts.total", (copy) => (counts(copy).total = "2")],
  ];
  for (const [path, change] of cases) {
    rejects(mutated(change), path);
  }
});

/* --- Counts, scores and limits ----------------------------------------------------- */

test("scores must be integers from 0 to 100", () => {
  for (const field of ["overall_score", "technical_knowledge", "knowledge_depth", "problem_solving", "communication", "resume_claim_accuracy"]) {
    for (const value of [-1, 101, 72.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      rejects(mutated((copy) => (firstAssessment(copy)[field] = value)), `items[0].assessment.${field}`);
    }
  }
  for (const value of [0, 100]) {
    assert.equal(
      parseInterviewHistory(mutated((copy) => (firstAssessment(copy).overall_score = value))).items[0].assessment?.overall_score,
      value
    );
  }
});

test("counts must be non-negative integers", () => {
  rejects(mutated((copy) => (firstItem(copy).answered_count = -1)), "items[0].answered_count");
  rejects(mutated((copy) => (firstItem(copy).answered_count = 1.5)), "items[0].answered_count");
  rejects(mutated((copy) => (firstAssessment(copy).turns_assessed = -2)), "items[0].assessment.turns_assessed");
  rejects(mutated((copy) => (firstAssessment(copy).turns_assessed = 0.5)), "items[0].assessment.turns_assessed");
  for (const key of ["total", "created", "in_progress", "completed", "other"]) {
    rejects(mutated((copy) => (counts(copy)[key] = -1)), `counts.${key}`);
    rejects(mutated((copy) => (counts(copy)[key] = 0.5)), `counts.${key}`);
  }
});

test("the limit must be an integer from 1 to 50 and cover the items returned", () => {
  for (const value of [0, -1, 51, 2.5]) {
    rejects(mutated((copy) => (copy.limit = value)), "limit");
  }
  rejects(mutated((copy) => (copy.limit = 1)), "items", "more items than the limit");
});

test("the total must equal created + in_progress + completed + other", () => {
  rejects(mutated((copy) => (counts(copy).total = 3)), "counts.total");
  rejects(mutated((copy) => (counts(copy).other = 1)), "counts.total");
  rejects(
    mutated((copy) => Object.assign(counts(copy), { total: 5, created: 1, in_progress: 1, completed: 1, other: 1 })),
    "counts.total"
  );
  const parsed = parseInterviewHistory(
    mutated((copy) => Object.assign(counts(copy), { total: 9, created: 1, in_progress: 2, completed: 4, other: 2 }))
  );
  assert.equal(parsed.counts.total, 9);
});

test("item ids must be unique", () => {
  rejects(mutated((copy) => ((copy.items as Json[])[1].id = firstItem(copy).id)), "items[1].id");
});

/* --- Dates -------------------------------------------------------------------------- */

test("timestamps must be ISO 8601 date-times with a zone", () => {
  for (const value of [
    "2026-12-05",
    "2026-12-05T10:56:12",
    "2026-12-05 10:56:12Z",
    "05/12/2026 10:56",
    "yesterday",
    "",
    "2026-13-01T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2025-02-29T00:00:00Z",
    "2026-12-32T00:00:00Z",
    "2026-12-05T24:00:00Z",
    "2026-12-05T10:60:00Z",
    "2026-12-05T10:56:61Z",
    "2026-12-05T10:56:12+25:00",
    "2026-12-05T10:56:12+05:60",
  ]) {
    rejects(mutated((copy) => (firstItem(copy).created_at = value)), "items[0].created_at", value);
  }
  rejects(mutated((copy) => (firstItem(copy).last_activity_at = "soon")), "items[0].last_activity_at");
  rejects(mutated((copy) => (firstAssessment(copy).created_at = "2026-12-05")), "items[0].assessment.created_at");

  for (const value of [
    "2026-12-05T10:56:12Z",
    "2026-12-05T10:56:12.481000Z",
    "2026-12-05T10:56:12+00:00",
    "2026-12-05T16:26:12+05:30",
    "2028-02-29T00:00:00Z",
  ]) {
    assert.equal(parseInterviewHistory(mutated((copy) => (firstItem(copy).created_at = value))).items[0].created_at, value);
  }
});

/* --- The error itself --------------------------------------------------------------- */

test("HistoryFormatError names the field but never repeats the data", () => {
  const secret = "PRIVATE-OBJECTIVE-TEXT";
  try {
    parseInterviewHistory(mutated((copy) => Object.assign(firstItem(copy), { objective: secret, difficulty: secret })));
    assert.fail("expected a HistoryFormatError");
  } catch (error) {
    assert.ok(error instanceof HistoryFormatError);
    assert.ok(error instanceof Error);
    assert.equal(error.name, "HistoryFormatError");
    assert.equal(error.path, "items[0].difficulty");
    assert.equal(error.message.includes(secret), false);
  }
});

/* --- Fetching through the shared API client ----------------------------------------- */

interface SentRequest {
  url: string;
  method: string;
  authorization: string | null;
}

const realFetch = globalThis.fetch;
let sent: SentRequest[];

beforeEach(() => {
  sent = [];
  setAccessToken(null);
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setAccessToken(null);
});

function stubFetch(respond: () => Response | Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("Authorization"),
    });
    return respond();
  }) as typeof fetch;
}

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

test("the limit is 50", () => {
  assert.equal(HISTORY_LIMIT, 50);
});

test("fetchInterviewHistory sends one GET to /interviews?limit=50 with the bearer token", async () => {
  setAccessToken("session-token");
  stubFetch(() => json(200, body()));

  const history = await fetchInterviewHistory();

  assert.deepEqual(sent, [
    { url: `${apiBaseUrl}/interviews?limit=50`, method: "GET", authorization: "Bearer session-token" },
  ]);
  assert.equal(history.items.length, 2);
  assert.deepEqual(history.counts, { total: 2, created: 0, in_progress: 1, completed: 1, other: 0 });
});

test("fetchInterviewHistory rejects a response whose limit is not the one requested", async () => {
  stubFetch(() => json(200, mutated((copy) => (copy.limit = 10))));
  await assert.rejects(fetchInterviewHistory(), (error: unknown) => {
    assert.ok(error instanceof HistoryFormatError);
    assert.equal(error.path, "limit");
    return true;
  });
});

test("fetchInterviewHistory rejects a malformed body with HistoryFormatError, not ApiError", async () => {
  stubFetch(() => json(200, { items: "none" }));
  await assert.rejects(fetchInterviewHistory(), (error: unknown) => {
    assert.ok(error instanceof HistoryFormatError);
    assert.ok(!(error instanceof ApiError));
    return true;
  });
});

test("ApiError from the client passes through unchanged", async () => {
  const cases: [() => Response | Promise<Response>, number][] = [
    [() => json(500, { detail: "Internal Server Error" }), 500],
    [() => json(503, { detail: "Database unavailable" }), 503],
    [() => json(401, { detail: "Invalid or expired credentials" }), 401],
    [() => Promise.reject(new TypeError("Failed to fetch")), 0],
  ];
  for (const [respond, status] of cases) {
    setAccessToken("session-token");
    stubFetch(respond);
    await assert.rejects(fetchInterviewHistory(), (error: unknown) => {
      assert.ok(error instanceof ApiError, `status ${status}`);
      assert.ok(!(error instanceof HistoryFormatError));
      assert.equal(error.status, status);
      return true;
    });
  }
});
