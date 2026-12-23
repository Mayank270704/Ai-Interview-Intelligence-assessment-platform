import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_CLAIM,
  RESUME_CLAIMS,
  STEP_COUNT,
  STEP_FADE_MS,
  STEP_INTERVAL_MS,
  STEP_KINDS,
  announcement,
  claimSteps,
  litAt,
  lightTimes,
  resumeClaim,
  sequenceDuration,
} from "./resume-model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const component = readFileSync(join(here, "ResumeIntelligence.tsx"), "utf8");
const css = readFileSync(join(here, "ResumeIntelligence.module.css"), "utf8");
const src = join(here, "..", "..");
const results = readFileSync(join(src, "services", "interview", "results.ts"), "utf8");
const feedback = readFileSync(join(src, "services", "interview", "feedback.ts"), "utf8");
const record = readFileSync(join(src, "app", "results", "InterviewRecord.tsx"), "utf8");
const statusTag = readFileSync(join(src, "components", "ui", "StatusTag.tsx"), "utf8");
const tokens = readFileSync(join(src, "styles", "tokens.css"), "utf8");
const components = readFileSync(join(src, "styles", "components.css"), "utf8");

const EXPECTED: Record<string, string[]> = {
  "Built a RAG-based PDF Reader": [
    "“Built a RAG-based PDF Reader”",
    "Skill claim: RAG, FAISS",
    "Investigate claim",
    "“Why did you choose FAISS for retrieval?”",
    "Supported",
  ],
  "Cut API response time by 40%": [
    "“Cut API response time by 40%”",
    "Number to check: 40%",
    "Investigate claim",
    "“How did you measure that 40%?”",
    "Supported after correction",
  ],
  "Designed the database for 10,000 users": [
    "“Designed the database for 10,000 users”",
    "Scale claim: 10,000 users",
    "Challenge",
    "“What breaks first at 10,000 users?”",
    "Not verified",
  ],
};

test("all three claims have their exact five steps, in order", () => {
  assert.deepEqual(STEP_KINDS, ["Resume", "Extracted", "Interview", "Question", "Result"]);
  assert.equal(STEP_COUNT, 5);
  assert.deepEqual(
    RESUME_CLAIMS.map((claim) => claim.claim),
    Object.keys(EXPECTED)
  );
  for (const claim of RESUME_CLAIMS) {
    const steps = claimSteps(claim);
    assert.deepEqual(
      steps.map((step) => step.kind),
      STEP_KINDS
    );
    assert.deepEqual(
      steps.map((step) => step.text),
      EXPECTED[claim.claim],
      claim.claim
    );
  }
});

test("the section starts on the PDF Reader", () => {
  assert.equal(DEFAULT_CLAIM, "pdf-reader");
  assert.equal(resumeClaim(DEFAULT_CLAIM).claim, "Built a RAG-based PDF Reader");
  assert.match(component, /useState\(DEFAULT_CLAIM\)/);
});

test("an unknown claim falls back to the first one rather than breaking", () => {
  assert.equal(resumeClaim("nope").id, DEFAULT_CLAIM);
});

test("results use the sample report's wording and tones", () => {
  const byResult = Object.fromEntries(RESUME_CLAIMS.map((claim) => [claim.result, claim.tone]));
  assert.deepEqual(byResult, {
    Supported: "supported",
    "Supported after correction": "supported",
    "Not verified": "neutral",
  });
  // The report's own words and tones for each of them.
  assert.match(statusTag, /supported: \{ tone: "supported", label: "Supported" \}/);
  assert.match(results, /SUPPORTED_AFTER_CORRECTION = "Supported after correction"/);
  assert.match(record, /\{ tone: "supported" as const, label: SUPPORTED_AFTER_CORRECTION \}/);
  assert.match(feedback, /not_verified: \{ label: "Not verified", tone: "neutral" \}/);
});

test("result colours are the report's status-tag colours", () => {
  const token = (name: string) => tokens.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1];
  // The report: .status-tag (neutral) and .status-tag--verified (supported).
  assert.match(components, /\.status-tag \{\s*--tag-fg: var\(--slate\);\s*--tag-bg: var\(--wash\);/);
  assert.match(components, /\.status-tag--verified \{ --tag-fg: var\(--verified\); --tag-bg: var\(--verified-tint\); \}/);
  const tag = css.slice(css.indexOf(".tag {"));
  assert.match(tag, new RegExp(`color: ${token("slate")};\\s*background: ${token("wash")};`));
  assert.match(
    css,
    new RegExp(`\\.tag\\[data-tone="supported"\\] \\{ color: ${token("verified")}; background: ${token("verified-tint")}; \\}`)
  );
  assert.match(
    css,
    new RegExp(`\\.tag\\[data-tone="unsupported"\\] \\{ color: ${token("unsupported")}; background: ${token("unsupported-tint")}; \\}`)
  );
  assert.match(
    css,
    new RegExp(`\\.tag\\[data-tone="uncertain"\\] \\{ color: ${token("unclear")}; background: ${token("unclear-tint")}; \\}`)
  );
});

test("the sequence lights the five steps in order in about 1.2 seconds", () => {
  const times = lightTimes();
  assert.equal(times.length, 5);
  assert.equal(times[0], 0);
  for (let index = 1; index < times.length; index += 1) {
    assert.equal(times[index] - times[index - 1], STEP_INTERVAL_MS);
  }
  assert.equal(sequenceDuration(), times[4] + STEP_FADE_MS);
  assert.ok(Math.abs(sequenceDuration() - 1200) <= 100, String(sequenceDuration()));
  // Lit from the top, one more each interval, never going back.
  let previous = 0;
  for (let at = 0; at <= sequenceDuration(); at += 20) {
    const lit = litAt(at);
    assert.ok(lit >= previous && lit <= 5);
    previous = lit;
  }
  assert.equal(litAt(0), 1);
  assert.equal(litAt(STEP_INTERVAL_MS * 2), 3);
  assert.equal(litAt(sequenceDuration()), 5);
});

test("the announcement gives the claim's full result", () => {
  assert.equal(
    announcement("response-time"),
    "Cut API response time by 40%. Investigate claim. Question: How did you measure that 40%? Result: Supported after correction."
  );
  assert.equal(
    announcement("database"),
    "Designed the database for 10,000 users. Challenge. Question: What breaks first at 10,000 users? Result: Not verified."
  );
});

test("the claims are real buttons with aria-pressed that play on click or key press", () => {
  assert.match(component, /role="group"\s+aria-labelledby=\{labelId\}/);
  assert.match(component, /<button[\s\S]*?type="button"/);
  assert.match(component, /aria-pressed=\{claim\.id === selected\}/);
  assert.match(component, /onClick=\{\(\) => press\(claim\.id\)\}/);
  // Hover and focus never replay the sequence.
  assert.doesNotMatch(component, /onPointerEnter|onMouseEnter|onFocus|onPointerLeave|onMouseLeave|onBlur/);
  // The old tags are gone.
  assert.doesNotMatch(component, /lp-chip|lp-extract/);
});

test("only a click or key press is announced, politely, once", () => {
  assert.match(component, /className="visually-hidden" role="status" aria-live="polite"/);
  const play = component.slice(component.indexOf("const play"), component.indexOf("const press"));
  assert.doesNotMatch(play, /setSpoken/);
  const timers = component.slice(component.indexOf("// Lights the steps"), component.indexOf("return ("));
  assert.doesNotMatch(timers, /setSpoken/);
  assert.equal(component.match(/setSpoken\(/g)?.length, 1);
  assert.match(component, /\\u00a0/);
});

test("it plays once on first view and restarts cleanly", () => {
  assert.match(component, /import \{ useInView \} from "\.\/motion";/);
  assert.match(component, /if \(inView && run === 0\) \{\s*play\(selected\);/);
  // Selecting resets the lit steps in the same render as the claim changes.
  assert.match(component, /setSelected\(id\);\s*setLit\(prefersReducedMotion\(\) \? STEP_COUNT : 0\);\s*setRun\(/);
  // Every timer of a run is cleared when the next run starts or on unmount.
  assert.match(component, /window\.setTimeout\(\(\) => setLit\(index \+ 1\), at\)/);
  assert.match(component, /return \(\) => \{\s*timers\.forEach\(\(timer\) => window\.clearTimeout\(timer\)\);\s*\};\s*\}, \[run\]\);/);
  // All steps start lit, so the server, the first client render and a page
  // without scripts agree and read in full.
  assert.match(component, /useState\(STEP_COUNT\)/);
});

test("steps are dimmed, never hidden, while unlit", () => {
  assert.match(component, /data-lit=\{index < lit \? "true" : undefined\}/);
  const dim = css.slice(css.indexOf('.step:not([data-lit="true"])'));
  assert.match(dim, /^[^}]*opacity: 0\.\d+;/);
  assert.doesNotMatch(css, /display: none/);
  const stepRules = css.match(/\.step[^{]*\{[^}]*\}/g) ?? [];
  for (const rule of stepRules) {
    assert.doesNotMatch(rule, /visibility: hidden|opacity: 0;/, rule);
  }
});

test("the note and the right-hand text stay", () => {
  assert.match(component, /Illustrative extraction flow\./);
  assert.match(component, /Resume intelligence/);
  assert.match(component, /Your resume becomes part of the interview\./);
  assert.match(component, /AI extracts skills, projects, experience and claims/);
  for (const title of ["Claims become questions", "Verified, not assumed", "ATS diagnostics too"]) {
    assert.match(component, new RegExp(title));
  }
});

test("styles: fixed heights, deeper gradient, focus ring, 44px targets, reduced motion", () => {
  // Every claim's text for a step shares one grid cell; the hidden ones keep their space.
  assert.match(css, /\.texts \{\s*display: grid;/);
  assert.match(css, /\.text \{\s*grid-area: 1 \/ 1;/);
  assert.match(component, /aria-hidden=\{shown \? undefined : true\}/);
  // White text sits on the deeper gradient, dark enough for AA.
  assert.match(
    css,
    /\.claim\[aria-pressed="true"\] \{\s*color: #fff;[^}]*background: linear-gradient\(100deg, #0e7490, #2563eb 48%, #7c3aed\)/
  );
  assert.doesNotMatch(css, /var\(--lp-grad\)/);
  assert.match(css, /cursor: pointer/);
  assert.match(css, /\.claim:focus-visible \{\s*outline: 2px solid/);
  assert.match(css, /\.claim:hover \{/);
  assert.match(css, /min-width: 44px/);
  assert.match(css, /min-height: 4[4-9]px/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /transition: none/);
  assert.match(reduced, /opacity: 1/);
  assert.match(component, /prefers-reduced-motion: reduce/);
});
