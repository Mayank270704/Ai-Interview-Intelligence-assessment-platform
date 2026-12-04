import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_AFTER_LOGIN, safeNextPath, withNext } from "./redirect.ts";

test("keeps internal paths with their query and hash", () => {
  assert.equal(safeNextPath("/dashboard"), "/dashboard");
  assert.equal(safeNextPath("/results?interviewId=abc-123"), "/results?interviewId=abc-123");
  assert.equal(safeNextPath("/interview/voice?interviewId=i1#top"), "/interview/voice?interviewId=i1#top");
});

test("falls back when next is missing or empty", () => {
  assert.equal(safeNextPath(null), DEFAULT_AFTER_LOGIN);
  assert.equal(safeNextPath(undefined), DEFAULT_AFTER_LOGIN);
  assert.equal(safeNextPath(""), DEFAULT_AFTER_LOGIN);
});

test("rejects every off-site form", () => {
  const hostile = [
    "https://evil.example/phish",
    "http://evil.example",
    "//evil.example/phish",
    "/\\evil.example",
    "\\\\evil.example",
    "/\\/evil.example",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "evil.example",
    "%2F%2Fevil.example",
    " /dashboard",
    "/dash\tboard",
    "/dash\nboard",
  ];
  for (const value of hostile) {
    assert.equal(safeNextPath(value), DEFAULT_AFTER_LOGIN, JSON.stringify(value));
  }
});

test("never sends a signed-in user back into the sign-in pages", () => {
  assert.equal(safeNextPath("/login"), DEFAULT_AFTER_LOGIN);
  assert.equal(safeNextPath("/login?next=/dashboard"), DEFAULT_AFTER_LOGIN);
  assert.equal(safeNextPath("/signup/"), DEFAULT_AFTER_LOGIN);
});

test("normalises dot segments without leaving the site", () => {
  assert.equal(safeNextPath("/resume/../dashboard"), "/dashboard");
  assert.equal(safeNextPath("/../../etc"), "/etc");
});

test("rejects absurdly long values", () => {
  assert.equal(safeNextPath(`/${"a".repeat(3000)}`), DEFAULT_AFTER_LOGIN);
});

test("withNext carries only a safe next between login and signup", () => {
  assert.equal(withNext("/signup", "/results?interviewId=i1"), "/signup?next=%2Fresults%3FinterviewId%3Di1");
  assert.equal(withNext("/signup", "https://evil.example"), "/signup");
  assert.equal(withNext("/login", null), "/login");
});
