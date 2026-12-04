import assert from "node:assert/strict";
import { test } from "node:test";

import { forgetAllProfiles, recallProfile, rememberProfile } from "./profile-memory.ts";

const result = (id: string) => ({ resume_id: id, candidate_id: `cand-${id}`, profile: {} as never });
const file = { name: "cv.pdf", size: 1000 };

test("a remembered profile is returned to its owner", () => {
  forgetAllProfiles();
  rememberProfile("user-a", file, result("r1"));
  assert.equal(recallProfile("user-a", "r1")?.result.candidate_id, "cand-r1");
});

test("another account never sees it", () => {
  forgetAllProfiles();
  rememberProfile("user-a", file, result("r1"));
  assert.equal(recallProfile("user-b", "r1"), null);
  assert.equal(recallProfile(null, "r1"), null);
});

test("unknown or missing ids return nothing", () => {
  forgetAllProfiles();
  assert.equal(recallProfile("user-a", "nope"), null);
  assert.equal(recallProfile("user-a", null), null);
});

test("only the five most recent profiles are kept", () => {
  forgetAllProfiles();
  for (let i = 1; i <= 7; i += 1) {
    rememberProfile("user-a", file, result(`r${i}`));
  }
  assert.equal(recallProfile("user-a", "r1"), null);
  assert.equal(recallProfile("user-a", "r2"), null);
  assert.ok(recallProfile("user-a", "r7"));
  assert.ok(recallProfile("user-a", "r3"));
});
