import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_VERB, STATEMENT_VERBS, announcement, statementVerb } from "./statement-model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const component = readFileSync(join(here, "Statement.tsx"), "utf8");
const css = readFileSync(join(here, "Statement.module.css"), "utf8");

const EXPECTED: Record<string, string> = {
  LISTENS: "Answer by text, voice or video. It reads every word.",
  REASONS: "It checks what’s correct, what’s missing and how deep you went.",
  ADAPTS: "Strong answer? It goes deeper. Stuck? It changes the topic.",
  EVALUATES: "Every score links back to something you actually said.",
};

test("all four pills have their exact line, in order", () => {
  assert.deepEqual(
    STATEMENT_VERBS.map((verb) => verb.id),
    Object.keys(EXPECTED)
  );
  for (const verb of STATEMENT_VERBS) {
    assert.equal(verb.line, EXPECTED[verb.id], verb.id);
  }
});

test("the section starts on Listens", () => {
  assert.equal(DEFAULT_VERB, "LISTENS");
  assert.equal(statementVerb(DEFAULT_VERB).line, EXPECTED.LISTENS);
});

test("selecting each pill shows its own line", () => {
  const shown = new Set<string>();
  for (const id of Object.keys(EXPECTED)) {
    const line = statementVerb(id).line;
    assert.equal(line, EXPECTED[id], id);
    shown.add(line);
  }
  assert.equal(shown.size, 4);
});

test("an unknown pill falls back to the first one rather than breaking", () => {
  assert.equal(statementVerb("NOPE").id, "LISTENS");
});

test("the announcement names the verb and its line", () => {
  assert.equal(announcement("ADAPTS"), `Adapts. ${EXPECTED.ADAPTS}`);
});

test("the pills are real buttons with aria-pressed, hover, focus and click", () => {
  assert.match(component, /role="group"\s+aria-label="[^"]+"/);
  assert.match(component, /<button[\s\S]*?type="button"/);
  assert.match(component, /aria-pressed=\{verb\.id === selected\}/);
  assert.match(component, /useState\(DEFAULT_VERB\)/);
  assert.match(component, /event\.pointerType === "mouse"/);
  assert.match(component, /onPointerEnter=\{hover\(verb\.id\)\}/);
  assert.match(component, /onFocus=\{\(\) => choose\(verb\.id\)\}/);
  assert.match(component, /onClick=\{\(\) => press\(verb\.id\)\}/);
  // No pointer-leave handler: the last pill stays selected.
  assert.doesNotMatch(component, /onPointerLeave|onMouseLeave|onBlur/);
});

test("only a click or key press is announced, politely", () => {
  assert.match(component, /role="status" aria-live="polite"/);
  assert.match(component, /className="visually-hidden" role="status"/);
  const hover = component.slice(component.indexOf("const choose"), component.indexOf("const press"));
  assert.doesNotMatch(hover, /setSpoken/);
  const hoverHandler = component.slice(component.indexOf("const hover"), component.indexOf("return ("));
  assert.doesNotMatch(hoverHandler, /setSpoken/);
  assert.match(component, /\\u00a0/);
});

test("the closing line stays", () => {
  assert.match(component, /Every answer changes what happens next\./);
});

test("styles: fixed-height line, gradient fill, focus ring, 44px targets, reduced motion", () => {
  // All lines share one grid cell; the hidden ones keep their space.
  assert.match(css, /\.lines \{\s*display: grid;/);
  assert.match(css, /\.line \{\s*grid-area: 1 \/ 1;/);
  assert.match(css, /visibility: hidden/);
  assert.match(component, /aria-hidden=\{shown \? undefined : true\}/);
  // A deeper cyan-blue-violet gradient, dark enough for white text at AA.
  assert.match(css, /\.verb\[aria-pressed="true"\] \{[^}]*background: linear-gradient\(100deg, #0e7490, #2563eb 48%, #7c3aed\)/);
  assert.match(css, /cursor: pointer/);
  assert.match(css, /\.verb:focus-visible \{\s*outline: 2px solid/);
  assert.match(css, /min-width: 44px/);
  assert.match(css, /min-height: 4[4-9]px/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /transition: none/);
});
