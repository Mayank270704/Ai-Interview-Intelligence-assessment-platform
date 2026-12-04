import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeScore } from "./scale.ts";

test("keeps in-range whole scores unchanged", () => {
  for (const value of [0, 1, 50, 78, 100]) {
    assert.equal(normalizeScore(value), value);
  }
});

test("rounds fractional scores to the nearest whole number", () => {
  assert.equal(normalizeScore(78.4), 78);
  assert.equal(normalizeScore(78.5), 79);
});

test("clamps out-of-range scores to the scale", () => {
  assert.equal(normalizeScore(-12), 0);
  assert.equal(normalizeScore(140), 100);
});

test("treats non-finite input as zero rather than breaking the track", () => {
  assert.equal(normalizeScore(Number.NaN), 0);
  assert.equal(normalizeScore(Number.POSITIVE_INFINITY), 0);
});
