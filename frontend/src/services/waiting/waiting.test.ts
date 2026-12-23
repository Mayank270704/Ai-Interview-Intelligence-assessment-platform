import assert from "node:assert/strict";
import { test } from "node:test";

import { clearInterviewDrafts, draftKey, loadDraft, saveDraft, type DraftStorage } from "../interview/drafts.ts";
import { formatElapsed, waitingMessage } from "./messages.ts";
import { GIVE_UP_AFTER_MS, SLOW_AFTER_MS, healthUrl, watchServerStart, type ServerState } from "./server-wake.ts";

/* --- waiting messages ------------------------------------------------------- */

test("messages change with elapsed time only", () => {
  assert.equal(waitingMessage("answer", 0), "Sending your answer.");
  assert.match(waitingMessage("answer", 5), /^Analysing your answer/);
  assert.match(waitingMessage("answer", 40), /^Still working/);
  assert.match(waitingMessage("answer", 80), /stays in the box/);
  assert.match(waitingMessage("upload", 10), /Google Gemini/);
  assert.match(waitingMessage("finish", 5), /preparing your report/);
  assert.match(waitingMessage("assessment", 95), /try again from your results/);
  assert.match(waitingMessage("start", 0), /first question/);
});

test("no message claims progress it can't measure", () => {
  for (const step of ["upload", "start", "answer", "finish", "assessment"] as const) {
    for (const seconds of [0, 5, 20, 40, 70, 120]) {
      assert.doesNotMatch(waitingMessage(step, seconds), /%|almost|nearly|done/i);
    }
  }
});

test("elapsed time reads as minutes and seconds", () => {
  assert.equal(formatElapsed(0), "0:00");
  assert.equal(formatElapsed(7.9), "0:07");
  assert.equal(formatElapsed(65), "1:05");
  assert.equal(formatElapsed(-3), "0:00");
});

/* --- server start-up banner ------------------------------------------------- */

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    now: () => now,
    setTimer: (callback: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at);
        if (due.length === 0) {
          break;
        }
        const [id, timer] = due[0];
        timers.delete(id);
        now = timer.at;
        timer.callback();
        await Promise.resolve();
        await Promise.resolve();
      }
      now = target;
    },
  };
}

test("a quick server never shows the banner", async () => {
  const clock = fakeClock();
  const states: ServerState[] = [];
  watchServerStart({ ...clock, ping: async () => true }, (state) => states.push(state));
  await clock.advance(0);
  await clock.advance(SLOW_AFTER_MS * 2);
  assert.deepEqual(states, ["checking", "ready"]);
});

test("a server slower than three seconds shows the banner until it answers", async () => {
  const clock = fakeClock();
  const states: ServerState[] = [];
  let answer: (healthy: boolean) => void = () => undefined;
  watchServerStart(
    { ...clock, ping: () => new Promise<boolean>((resolve) => (answer = resolve)) },
    (state) => states.push(state),
  );
  await clock.advance(SLOW_AFTER_MS - 1);
  assert.deepEqual(states, ["checking"]);
  await clock.advance(1);
  assert.deepEqual(states, ["checking", "slow"]);
  answer(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(states, ["checking", "slow", "ready"]);
});

test("failed checks are retried, then reported as unreachable", async () => {
  const clock = fakeClock();
  const states: ServerState[] = [];
  let pings = 0;
  watchServerStart(
    {
      ...clock,
      ping: async () => {
        pings += 1;
        return false;
      },
    },
    (state) => states.push(state),
  );
  await clock.advance(GIVE_UP_AFTER_MS + 10_000);
  assert.ok(pings > 2);
  assert.deepEqual(states, ["checking", "slow", "unreachable"]);
});

test("stopping the watch silences it", async () => {
  const clock = fakeClock();
  const states: ServerState[] = [];
  const stop = watchServerStart({ ...clock, ping: () => new Promise<boolean>(() => undefined) }, (state) =>
    states.push(state),
  );
  stop();
  await clock.advance(SLOW_AFTER_MS * 3);
  assert.deepEqual(states, ["checking"]);
});

test("the health URL sits next to the API routes", () => {
  assert.equal(healthUrl("https://api.example.com/api/v1"), "https://api.example.com/api/v1/health");
  assert.equal(healthUrl("http://localhost:8000/api/v1/"), "http://localhost:8000/api/v1/health");
});

/* --- answer drafts ---------------------------------------------------------- */

function memoryStorage(): DraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
    key: (index) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
}

test("drafts are kept per interview and turn", () => {
  const storage = memoryStorage();
  saveDraft(storage, "i1", "t1", "My answer so far");
  assert.equal(loadDraft(storage, "i1", "t1"), "My answer so far");
  assert.equal(loadDraft(storage, "i1", "t2"), "");
  assert.equal(loadDraft(storage, "i2", "t1"), "");
  assert.ok(storage.data.has(draftKey("i1", "t1")));
});

test("a blank draft is removed, not stored", () => {
  const storage = memoryStorage();
  saveDraft(storage, "i1", "t1", "text");
  saveDraft(storage, "i1", "t1", "   ");
  assert.equal(storage.length, 0);
});

test("accepting an answer clears only that interview's drafts", () => {
  const storage = memoryStorage();
  saveDraft(storage, "i1", "t1", "a");
  saveDraft(storage, "i1", "t2", "b");
  saveDraft(storage, "i2", "t9", "other interview");
  storage.setItem("unrelated", "x");
  clearInterviewDrafts(storage, "i1");
  assert.deepEqual([...storage.data.keys()].sort(), [draftKey("i2", "t9"), "unrelated"].sort());
});

test("unavailable or failing storage never throws", () => {
  const broken: DraftStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {
      throw new Error("denied");
    },
    key: () => null,
    get length(): number {
      throw new Error("denied");
    },
  };
  assert.equal(loadDraft(null, "i", "t"), "");
  assert.equal(loadDraft(broken, "i", "t"), "");
  assert.doesNotThrow(() => saveDraft(broken, "i", "t", "text"));
  assert.doesNotThrow(() => clearInterviewDrafts(broken, "i"));
  assert.doesNotThrow(() => saveDraft(null, "i", "t", "text"));
});
