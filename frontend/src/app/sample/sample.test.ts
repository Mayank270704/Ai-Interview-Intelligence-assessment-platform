import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/*
 * /sample is public and static: it must make no request of any kind. The page,
 * and every module it renders, are checked for anything that could reach the
 * network: fetch, the API client and the services built on it, and sign-in.
 */

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, "..", "..");

const PAGE_FILES = [
  "app/sample/page.tsx",
  "app/sample/SampleReport.tsx",
  "app/sample/sample-data.ts",
  "app/results/AssessmentReport.tsx",
  "app/results/InterviewRecord.tsx",
  "app/results/InterviewTranscript.tsx",
  "app/results/AnswerFeedback.tsx",
];

const FORBIDDEN = [
  /\bfetch\s*\(/,
  /XMLHttpRequest|EventSource|WebSocket|sendBeacon/,
  /from "@\/services\/api\/client"/,
  /from "@\/services\/(interview|resume|voice|usage)"/,
  /from "@\/context\/AuthContext"/,
  /from "@\/lib\/supabase/,
  /RequireAuth/,
];

test("the sample page and what it renders make no requests", () => {
  for (const file of PAGE_FILES) {
    const source = readFileSync(join(src, file), "utf-8");
    for (const pattern of FORBIDDEN) {
      assert.doesNotMatch(source, pattern, `${file} must not use ${pattern}`);
    }
  }
});

test("the server start-up check skips the sample page", () => {
  const banner = readFileSync(join(src, "components/waiting/ServerWakeBanner.tsx"), "utf-8");
  assert.match(banner, /OFFLINE_PATHS = new Set\(\["\/sample"\]\)/);
});

test("the fixture is a labelled, complete fictional interview", () => {
  const data = JSON.parse(readFileSync(join(here, "sample-interview.json"), "utf-8"));
  assert.equal(data.fictional, true);
  assert.match(data.candidate.name, /fictional/);
  assert.equal(data.interview.status, "completed");
  assert.equal(data.interview.turns.length, 5);
  assert.ok(data.interview.turns.every((turn: { answer: string | null }) => turn.answer));
  assert.equal(data.assessment.turns_assessed, 5);
  assert.equal(typeof data.assessment.overall_score, "number");
});

test("the landing page links to the sample", () => {
  const hero = readFileSync(join(src, "components/landing/Hero.tsx"), "utf-8");
  assert.match(hero, /href="\/sample"/);
});

test("the printed report puts the whole summary first, then the details on a new page", () => {
  const report = readFileSync(join(src, "app/results/AssessmentReport.tsx"), "utf-8");
  const order = ["dimensions-heading", "narrative-heading", "Strengths", "Areas to improve", "measures-heading", "How these scores are calculated"];
  const positions = order.map((marker) => report.indexOf(marker));
  assert.ok(positions.every((position) => position > 0), "every marker is present");
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "summary before details");
  const css = readFileSync(join(src, "app/results/results.module.css"), "utf-8");
  assert.match(css, /\.details \{ break-before: page; \}/);
  // Grids print as block flow: Chrome lets headings overlap at grid page breaks.
  assert.match(css, /\.report,\s*\.subsection \{ display: block; \}/);
  const banner = readFileSync(join(src, "components/waiting/waiting.module.css"), "utf-8");
  assert.match(banner, /@media print \{\s*\.region \{\s*display: none;/);
});

// Small boxes kept whole on one page (break-inside: avoid), so they may stay grids.
const PRINT_GRID_ALLOWED = new Set(["head", "loading", "loadError", "judgements", "titleRow", "generateActions", "nextActions", "turnAnswer", "feedback"]);

test("in print, every report grid is block flow, so long interviews never overlap", () => {
  const css = readFileSync(join(src, "app/results/results.module.css"), "utf-8")
    .replace(/\r\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const [screen, print] = css.split("@media print {");
  const grids = new Set<string>();
  for (const rule of screen.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (/display:\s*grid/.test(rule[2])) {
      for (const selector of rule[1].split(",")) {
        const name = selector.trim().match(/^\.([A-Za-z]+)$/)?.[1];
        if (name) grids.add(name);
      }
    }
  }
  const blockRules = [...print.matchAll(/([^{}]+)\{\s*display: (?:block|flex|none);/g)].map((rule) => rule[1]);
  const printedAsBlock = (name: string) =>
    blockRules.some((selectors) => selectors.split(",").some((selector) => selector.trim() === `.${name}`));
  const missing = [...grids].filter((name) => !PRINT_GRID_ALLOWED.has(name) && !printedAsBlock(name));
  assert.deepEqual(missing, [], "grid boxes that would print as grids");
  // An inline-block cannot split across pages, and a tall one overlaps what follows.
  assert.doesNotMatch(print, /inline-block/);
  // Nothing after the report may start a page of its own (a blank last page).
  assert.match(print, /:global\(\.app-content\) ~ \* \{ display: none; \}/);
});
