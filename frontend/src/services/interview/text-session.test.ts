import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_ANSWER_CHARS, answerLengthNote, countWords, isSubmitShortcut, submitErrorAdvice } from "./text-session.ts";

test("answers are capped at the backend's 8,000 characters, with a count shown near the limit", () => {
  assert.equal(MAX_ANSWER_CHARS, 8_000);
  assert.equal(answerLengthNote("a".repeat(7_199)), null);
  assert.equal(answerLengthNote("a".repeat(7_200)), "7,200 / 8,000 characters");
  assert.equal(answerLengthNote("a".repeat(8_000)), "8,000 / 8,000 characters");
});

test("an answer the server refuses as too long keeps the text and shows the server's reason", () => {
  const advice = submitErrorAdvice(422, "An answer can be at most 8,000 characters; this one has 9,000.");
  assert.equal(advice.recovery, "resubmit");
  assert.match(advice.message, /at most 8,000 characters/);
  assert.match(advice.message, /still here/);
});

test("502: nothing was saved, so the same answer is submitted again", () => {
  const advice = submitErrorAdvice(502, "The AI service didn't respond in time. Please try again in a moment.");
  assert.equal(advice.recovery, "resubmit");
  assert.match(advice.message, /nothing was saved/);
});

test("network failure: submitting again is offered, and the 409 that may follow is explained", () => {
  const advice = submitErrorAdvice(0, "Unable to reach the server. Please check your connection and try again.");
  assert.equal(advice.recovery, "resubmit");
  assert.match(advice.message, /if it already arrived/);
});

test("409 turn already answered: reload to reach the next question", () => {
  const advice = submitErrorAdvice(409, "Interview turn already answered");
  assert.equal(advice.recovery, "reload");
  assert.equal(advice.title, "Your answer was already received");
});

test("409 interview completed: reload", () => {
  const advice = submitErrorAdvice(409, "Interview has already been completed and cannot accept new answers");
  assert.equal(advice.recovery, "reload");
  assert.equal(advice.title, "This interview has already ended");
});

test("a 409 without detail (the client's generic fallback) is not mistaken for an ended interview", () => {
  const advice = submitErrorAdvice(409, "The request could not be completed.");
  assert.equal(advice.recovery, "reload");
  assert.equal(advice.title, "This question is no longer current");
});

test("other 409s, 404 and 400 also reload; they mean the page is out of date", () => {
  for (const [status, detail] of [
    [409, "Interview turn is not current"],
    [409, "Interview has no pending turn"],
    [404, "Interview turn not found"],
    [400, "Interview turn does not belong to this interview"],
  ] as const) {
    assert.equal(submitErrorAdvice(status, detail).recovery, "reload", `${status} ${detail}`);
  }
});

test("unknown failures keep the answer and offer to submit again", () => {
  const advice = submitErrorAdvice(500, "Something went wrong on our end. Please try again in a moment.");
  assert.equal(advice.recovery, "resubmit");
  assert.match(advice.message, /Your answer is still here/);
  assert.equal(submitErrorAdvice(null, null).recovery, "resubmit");
});

test("submit shortcut: Ctrl or Cmd with Enter, never mid-composition or on plain Enter", () => {
  const key = (overrides: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; isComposing: boolean }>) => ({
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    ...overrides,
  });
  assert.equal(isSubmitShortcut(key({ ctrlKey: true })), true);
  assert.equal(isSubmitShortcut(key({ metaKey: true })), true);
  assert.equal(isSubmitShortcut(key({})), false);
  assert.equal(isSubmitShortcut(key({ ctrlKey: true, isComposing: true })), false);
  assert.equal(isSubmitShortcut(key({ key: "a", ctrlKey: true })), false);
});

test("word count ignores surrounding and repeated whitespace", () => {
  assert.equal(countWords(""), 0);
  assert.equal(countWords("   \n "), 0);
  assert.equal(countWords("One"), 1);
  assert.equal(countWords("  A hybrid   index\ntrades recall\tfor speed.  "), 7);
});

test("a usage refusal keeps the answer and points to finishing the interview", () => {
  const advice = submitErrorAdvice(429, "This site has used all of today's AI requests. You can try again tomorrow at 5:30 AM.");
  assert.equal(advice.recovery, "resubmit");
  assert.match(advice.message, /^This site has used all of today's AI requests\. You can try again tomorrow at 5:30 AM\. Your answer is still here\./);
  assert.match(advice.message, /finish the interview now to get a report/);
  assert.equal(submitErrorAdvice(503, "AI features are paused on this site right now.").recovery, "resubmit");
});
