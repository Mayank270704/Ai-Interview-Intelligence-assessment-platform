import assert from "node:assert/strict";
import { test } from "node:test";

import { isCurrent, shellVariantFor } from "./routes.ts";

test("the landing page gets no application chrome", () => {
  assert.equal(shellVariantFor("/"), "none");
  assert.equal(shellVariantFor(null), "none");
});

test("login and signup carry their own brand, so the site header steps aside", () => {
  for (const path of ["/login", "/signup", "/login/", "/signup/"]) {
    assert.equal(shellVariantFor(path), "none", path);
  }
});

test("every interview room is a focus route", () => {
  for (const path of ["/interview/text", "/interview/voice", "/interview/video", "/interview/voice/"]) {
    assert.equal(shellVariantFor(path), "focus", path);
  }
});

test("setup and every other route keep the full header", () => {
  for (const path of ["/interview/setup", "/dashboard", "/results", "/resume/upload", "/sample", "/missing"]) {
    assert.equal(shellVariantFor(path), "app", path);
  }
});

test("current-page matching ignores a trailing slash and nothing else", () => {
  assert.equal(isCurrent("/dashboard/", "/dashboard"), true);
  assert.equal(isCurrent("/dashboard", "/dashboard"), true);
  assert.equal(isCurrent("/dashboard/extra", "/dashboard"), false);
});
