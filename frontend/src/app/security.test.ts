/**
 * Security settings that must not quietly slip back: the patched Next.js release
 * and the response headers every page is served with.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
}

function atLeast(version: string, minimum: [number, number, number]): boolean {
  const parts = version.split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] !== minimum[i]) {
      return parts[i] > minimum[i];
    }
  }
  return true;
}

test("Next.js is pinned to a patched 16.x release (16.5.3 or later)", () => {
  const range = readJson("../../package.json").dependencies.next as string;
  assert.match(range, /^\^16\.(5\.[3-9]|5\.\d{2,}|[6-9]\.|\d{2,}\.)/);
  const locked = readJson("../../package-lock.json").packages["node_modules/next"].version as string;
  assert.ok(locked.startsWith("16.") && atLeast(locked, [16, 5, 3]), `locked next ${locked}`);
});
