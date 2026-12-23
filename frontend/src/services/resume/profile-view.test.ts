import assert from "node:assert/strict";
import { test } from "node:test";

import { categoryKey, groupTechnologies, safeLink } from "./profile-view.ts";

test("categories differing only in case, spacing or a plural are one group", () => {
  assert.equal(categoryKey("Tool"), categoryKey("Tools"));
  assert.equal(categoryKey(" TOOLS "), categoryKey("tool"));
  assert.equal(categoryKey("Cloud  services"), categoryKey("cloud service"));
  assert.equal(categoryKey("Databases"), "database");
  for (const kept of ["OS", "Class", "Status", "Analysis", "AWS"]) {
    assert.equal(categoryKey(kept), kept.toLowerCase(), kept);
  }
  assert.equal(categoryKey(null), "other");
});

test("tool and tools merge under the plural label, without repeating a technology", () => {
  const groups = groupTechnologies([
    { name: "Git", category: "Tool" },
    { name: "Python", category: "Language" },
    { name: "Docker", category: "Tools" },
    { name: "docker", category: "tools" },
    { name: "Mystery", category: null },
    { name: "Go", category: "Languages" },
  ]);
  assert.deepEqual(groups, [
    ["Tools", ["Git", "Docker"]],
    ["Languages", ["Python", "Go"]],
    ["Other", ["Mystery"]],
  ]);
});

test("an explicit Other category joins the uncategorised ones, last", () => {
  const groups = groupTechnologies([
    { name: "A", category: "others" },
    { name: "B", category: "Frameworks" },
    { name: "C", category: "" },
  ]);
  assert.deepEqual(groups, [
    ["Frameworks", ["B"]],
    ["Other", ["A", "C"]],
  ]);
});

test("certification links are shown only for http and https", () => {
  assert.equal(safeLink("https://example.com/cert/1"), "https://example.com/cert/1");
  assert.equal(safeLink("credly.com/badges/abc"), "https://credly.com/badges/abc");
  assert.equal(safeLink("javascript:alert(1)"), null);
  assert.equal(safeLink(""), null);
  assert.equal(safeLink(null), null);
});
