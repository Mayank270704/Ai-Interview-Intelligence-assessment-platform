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

import { apiOrigin, contentSecurityPolicy, securityHeaders } from "../security-headers.ts";

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources] as [string, string[]];
    }),
  );
}

const production = { apiUrl: "https://api.example.com/api/v1", isDev: false };

test("every page gets the CSP, nosniff, Referrer-Policy, Permissions-Policy and no framing", () => {
  const headers = new Map(securityHeaders(production).map(({ key, value }) => [key, value]));
  assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(headers.get("X-Frame-Options"), "DENY");
  const permissions = headers.get("Permissions-Policy") ?? "";
  assert.match(permissions, /(^|, )camera=\(self\)(,|$)/);
  assert.match(permissions, /(^|, )microphone=\(self\)(,|$)/);
  assert.match(permissions, /(^|, )geolocation=\(\)(,|$)/);
  // Edge logs "Unrecognized feature" for these on every page.
  for (const unknown of ["browsing-topics", "interest-cohort"]) {
    assert.ok(!permissions.includes(unknown), unknown);
  }
  assert.equal(directives(headers.get("Content-Security-Policy") ?? "").get("frame-ancestors")?.join(" "), "'none'");
});

test("the CSP allows the API origin, and audio from blob: and data: URLs", () => {
  const csp = directives(contentSecurityPolicy(production));
  assert.deepEqual(csp.get("connect-src"), ["'self'", "https://api.example.com"]);
  assert.deepEqual(csp.get("media-src"), ["'self'", "blob:", "data:"]);
  assert.deepEqual(csp.get("default-src"), ["'self'"]);
  assert.deepEqual(csp.get("object-src"), ["'none'"]);
  assert.deepEqual(csp.get("base-uri"), ["'self'"]);
  assert.deepEqual(csp.get("form-action"), ["'self'"]);
});

test("eval and the hot-reload socket are allowed only in development", () => {
  const prod = directives(contentSecurityPolicy(production));
  assert.ok(!prod.get("script-src")?.includes("'unsafe-eval'"));
  assert.ok(!prod.get("connect-src")?.includes("ws:"));
  const dev = directives(contentSecurityPolicy({ apiUrl: "http://localhost:8000/api/v1", isDev: true }));
  assert.ok(dev.get("script-src")?.includes("'unsafe-eval'"));
  assert.deepEqual(dev.get("connect-src"), ["'self'", "http://localhost:8000", "ws:", "wss:"]);
});

test("the API origin keeps its port and drops the path; a bad URL adds nothing", () => {
  assert.equal(apiOrigin("http://localhost:8000/api/v1"), "http://localhost:8000");
  assert.equal(apiOrigin("not a url"), null);
  assert.deepEqual(directives(contentSecurityPolicy({ apiUrl: "not a url", isDev: false })).get("connect-src"), ["'self'"]);
});

test("next.config.ts applies the headers to every route", () => {
  const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf-8");
  assert.match(config, /source: "\/:path\*"/);
  assert.match(config, /securityHeaders\(\{ apiUrl, isDev: process\.env\.NODE_ENV === "development" \}\)/);
});
