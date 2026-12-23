import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  LAST_STEP,
  PINNED_QUERY,
  PIPELINE_STEPS,
  REDUCED_QUERY,
  STEP_COUNT,
  fillFromMarker,
  fillFromProgress,
  pinnedProgress,
  progressForStep,
  stepFromFill,
  stepFromProgress,
  stepState,
} from "./pipeline-model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const component = readFileSync(join(here, "AdaptivePipeline.tsx"), "utf8");
const css = readFileSync(join(here, "AdaptivePipeline.module.css"), "utf8");

test("six steps tell one story, word for word, in order", () => {
  assert.deepEqual(
    PIPELINE_STEPS.map((step) => [step.label, step.story]),
    [
      ["Candidate Answer", "“I split the PDF into chunks and used FAISS to search.”"],
      ["Answer Intelligence", "Correct, but moderate depth. No chunk size given."],
      ["Knowledge State", "Vector search: demonstrated. Chunking: needs evidence."],
      ["Interviewer Brain", "The gap is chunking, so stay on this topic."],
      ["AI Decision", "DEEPEN"],
      ["Next Question", "“How did you choose the chunk size, and what happens if it’s too big?”"],
    ]
  );
  assert.equal(STEP_COUNT, 6);
  assert.equal(LAST_STEP, 5);
});

test("the story uses typographic quotes and apostrophes only", () => {
  for (const step of PIPELINE_STEPS) {
    assert.doesNotMatch(step.story, /["']/, step.label);
    assert.doesNotMatch(step.sub, /["']/, step.label);
  }
});

test("no step carries a fixed accent any more", () => {
  for (const step of PIPELINE_STEPS) {
    assert.equal("accent" in step, false, step.label);
  }
  assert.doesNotMatch(component, /accent/);
});

test("pinned progress is clamped and safe", () => {
  assert.equal(pinnedProgress(0, 1000), 0);
  assert.equal(pinnedProgress(500, 1000), 0.5);
  assert.equal(pinnedProgress(1000, 1000), 1);
  assert.equal(pinnedProgress(-300, 1000), 0);
  assert.equal(pinnedProgress(5000, 1000), 1);
  assert.equal(pinnedProgress(100, 0), 0);
  assert.equal(pinnedProgress(100, -5), 0);
  assert.equal(pinnedProgress(Number.NaN, 1000), 0);
});

test("progress maps to steps at every edge", () => {
  assert.equal(stepFromProgress(0), 0);
  for (let k = 1; k < STEP_COUNT; k += 1) {
    const boundary = k / STEP_COUNT;
    assert.equal(stepFromProgress(boundary - 0.001), k - 1, `just before boundary ${k}`);
    assert.equal(stepFromProgress(boundary), k, `at boundary ${k}`);
    assert.equal(stepFromProgress(boundary + 0.001), k, `just after boundary ${k}`);
  }
  assert.equal(stepFromProgress(0.999), 5);
  assert.equal(stepFromProgress(1), 5);
  assert.equal(stepFromProgress(-1), 0);
  assert.equal(stepFromProgress(7), 5);
  assert.equal(stepFromProgress(Number.NaN), 0);
  assert.equal(stepFromProgress(Number.POSITIVE_INFINITY), 0);
});

test("the line reaches each number exactly when its step becomes current", () => {
  assert.equal(fillFromProgress(0), 0);
  for (let k = 0; k <= LAST_STEP; k += 1) {
    const at = k / STEP_COUNT;
    assert.ok(Math.abs(fillFromProgress(at) - k / LAST_STEP) < 1e-9, `fill at step ${k + 1}`);
    assert.equal(stepFromFill(fillFromProgress(at)), k, `node ${k + 1} lit with its step`);
    assert.equal(stepFromProgress(at), k);
  }
  // Full for the whole of the last share, and never beyond.
  assert.equal(fillFromProgress(0.9), 1);
  assert.equal(fillFromProgress(1), 1);
  assert.equal(fillFromProgress(3), 1);
  assert.equal(fillFromProgress(-2), 0);
  // It only ever grows as the page scrolls down.
  let previous = -1;
  for (let i = 0; i <= 1000; i += 1) {
    const fill = fillFromProgress(i / 1000);
    assert.ok(fill >= previous);
    previous = fill;
  }
});

test("fill maps back to the last number the line touches", () => {
  assert.equal(stepFromFill(0), 0);
  assert.equal(stepFromFill(0.199), 0);
  assert.equal(stepFromFill(0.2), 1);
  assert.equal(stepFromFill(0.6), 3);
  assert.equal(stepFromFill(0.8), 4);
  assert.equal(stepFromFill(0.999), 4);
  assert.equal(stepFromFill(1), 5);
  assert.equal(stepFromFill(2), 5);
  assert.equal(stepFromFill(-1), 0);
  assert.equal(stepFromFill(Number.NaN), 0);
});

test("unpinned, the line follows the middle of the screen", () => {
  assert.equal(fillFromMarker(100, 200, 700), 0);
  assert.equal(fillFromMarker(200, 200, 700), 0);
  assert.equal(fillFromMarker(450, 200, 700), 0.5);
  assert.equal(fillFromMarker(700, 200, 700), 1);
  assert.equal(fillFromMarker(900, 200, 700), 1);
  // A collapsed list cannot divide by zero.
  assert.equal(fillFromMarker(100, 300, 300), 0);
  assert.equal(fillFromMarker(300, 300, 300), 1);
});

test("clicking a step lands inside that step's share", () => {
  assert.equal(progressForStep(0), 0);
  for (let k = 0; k <= LAST_STEP; k += 1) {
    const p = progressForStep(k);
    assert.equal(stepFromProgress(p), k, `step ${k + 1}`);
    assert.ok(p >= 0 && p <= 1);
    // Robust to a pixel of rounding either way on a 1000px scroll.
    assert.equal(stepFromProgress(p - 0.001), k, `step ${k + 1} minus a pixel`);
    assert.equal(stepFromProgress(p + 0.001), k, `step ${k + 1} plus a pixel`);
  }
  assert.equal(progressForStep(-3), 0);
  assert.equal(progressForStep(99), progressForStep(LAST_STEP));
});

test("each step knows if it is done, current or upcoming", () => {
  assert.deepEqual(
    PIPELINE_STEPS.map((_, index) => stepState(index, 2)),
    ["done", "done", "current", "upcoming", "upcoming", "upcoming"]
  );
  assert.equal(stepState(0, 0), "current");
});

test("scroll tracking is passive, frame-throttled and only while on screen", () => {
  assert.match(component, /addEventListener\("scroll", schedule, \{ passive: true \}\)/);
  assert.match(component, /addEventListener\("resize", schedule, \{ passive: true \}\)/);
  assert.match(component, /removeEventListener\("scroll", schedule\)/);
  assert.match(component, /requestAnimationFrame\(update\)/);
  assert.match(component, /cancelAnimationFrame/);
  assert.match(component, /new IntersectionObserver/);
  assert.match(component, /observer\?\.disconnect\(\)/);
  // The line is written to a CSS variable, not React state.
  assert.match(component, /setProperty\("--pl-fill"/);
  // The step is read from the line as drawn, in both modes.
  assert.match(component, /const nextStep = stepFromFill\(rounded\)/);
  // Never blocks or takes over scrolling.
  assert.doesNotMatch(component, /preventDefault/);
  assert.doesNotMatch(component, /addEventListener\("(wheel|touchmove|touchstart)"/);
  assert.doesNotMatch(css, /scroll-snap/);
  // Server and client agree on the first render.
  assert.match(component, /useState\(0\)/);
});

test("steps are real buttons that scroll to their step", () => {
  assert.match(component, /<button\s+type="button"/);
  assert.match(component, /aria-current=\{index === step \? "step" : undefined\}/);
  assert.match(component, /onClick=\{\(\) => goTo\(index\)\}/);
  assert.match(component, /window\.scrollTo\(/);
  assert.match(component, /behavior: "smooth"/);
  assert.match(component, /behavior: "auto"/);
});

test("heading, lede, illustrative note and all four features stay", () => {
  assert.match(component, /id="how-it-works"/);
  assert.match(component, /Interviews that think\./);
  assert.match(component, /Each turn is a decision, not a lookup\./);
  assert.match(component, /Illustrative example\./);
  for (const title of [
    "Dynamic Question Generation",
    "Adaptive Difficulty",
    "Interviewer Brain",
    "Knowledge State",
  ]) {
    assert.match(component, new RegExp(`title: "${title}"`));
  }
  assert.match(component, /className="lp-feature"/);
});

test("screen readers get the whole story without a live region", () => {
  assert.match(component, /className=\{styles\.story\} aria-hidden="true"/);
  assert.match(component, /<ol className="visually-hidden"/);
  assert.match(component, /\{item\.label\}: \{item\.story\}/);
  assert.doesNotMatch(component, /aria-live/);
});

test("styles: pinning query, fixed-height story, focus ring, targets, reduced motion", () => {
  // The CSS repeats the pinning query exactly.
  assert.ok(css.includes(`@media ${PINNED_QUERY}`), "pinned media query matches the model");
  assert.equal(REDUCED_QUERY, "(prefers-reduced-motion: reduce)");
  const pinned = css.slice(css.indexOf(`@media ${PINNED_QUERY}`));
  assert.match(pinned, /position: sticky;/);
  assert.match(pinned, /top: var\(--pl-header\)/);
  assert.match(pinned, /height: 250vh/);
  // Pinning waits for JS, so the page reads normally without it.
  assert.match(pinned, /:global\(\.lp-js\) \.panel/);
  assert.match(css, /\.storyItem \{\s*grid-area: 1 \/ 1;/);
  assert.match(css, /\.step:focus-visible \{\s*outline: 2px solid/);
  assert.match(css, /\.step \{[^}]*min-height: 48px/);
  assert.match(css, /cursor: pointer/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.storyItem \{\s*grid-area: auto;\s*opacity: 1;\s*visibility: visible;/);
  assert.match(reduced, /\.line::after \{ clip-path: none; \}/);
  assert.match(css, /:global\(html:not\(\.lp-js\)\) \.storyItem/);
});
