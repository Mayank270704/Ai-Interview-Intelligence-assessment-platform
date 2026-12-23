import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ANSWERS,
  CENTER,
  CORE_RADIUS,
  DEFAULT_ANSWER,
  DEFAULT_SKILL,
  NODE,
  NOT_TESTED,
  NO_EVIDENCE,
  SKILLS,
  VIEW,
  answerAnnouncement,
  edgeEnds,
  knowledgeView,
  panelFor,
  skillAnnouncement,
  valuesAfter,
} from "./knowledge-model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const component = readFileSync(join(here, "KnowledgeState.tsx"), "utf8");
const css = readFileSync(join(here, "KnowledgeState.module.css"), "utf8");

const n = null;
// Python, RAG, LLMs, FastAPI, Vector Databases, SQL, System Design
const EXPECTED_VALUES: Record<number, (number | null)[]> = {
  1: [62, 58, 50, n, n, n, n],
  2: [62, 70, 50, n, 68, n, n],
  3: [78, 70, 50, 79, 68, n, n],
  4: [78, 82, 74, 79, 68, n, n],
  5: [88, 82, 74, 79, 68, 61, 45],
};

const EXPECTED_REASONS: Record<string, string> = {
  Python: "Clear on structure, testing and error handling.",
  RAG: "Explained retrieval well and corrected the chunk size answer.",
  LLMs: "Good on prompts. Less clear on model limits.",
  FastAPI: "Explained validation and async routes with a real example.",
  "Vector Databases": "Knew why FAISS fits. Did not cover index growth.",
  SQL: "Correct on joins. Unsure about indexes.",
  "System Design": "Struggled with scaling. Asked again next time.",
};

const EXPECTED_COVERED = [
  "Described the PDF reader project.",
  "Explained why FAISS was chosen.",
  "Walked through the API design.",
  "Fixed an earlier mistake about chunk size.",
  "Discussed scaling the database.",
];

test("seven skills, in diagram order, each with its exact reason", () => {
  assert.deepEqual(
    SKILLS.map((skill) => skill.id),
    Object.keys(EXPECTED_REASONS)
  );
  for (const skill of SKILLS) {
    assert.equal(skill.reason, EXPECTED_REASONS[skill.id], skill.id);
  }
  assert.equal(NOT_TESTED, "Not tested yet");
  assert.equal(NO_EVIDENCE, "No evidence yet, so it isn’t scored.");
});

test("five answers, each with what it covered", () => {
  assert.deepEqual(
    ANSWERS.map((answer) => answer.number),
    [1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    ANSWERS.map((answer) => answer.covered),
    EXPECTED_COVERED
  );
});

test("each answer keeps the values from the answers before it", () => {
  for (const [answer, expected] of Object.entries(EXPECTED_VALUES)) {
    const values = valuesAfter(Number(answer));
    assert.deepEqual(
      SKILLS.map((skill) => values[skill.id]),
      expected,
      `after answer ${answer}`
    );
    const view = knowledgeView(Number(answer), DEFAULT_SKILL);
    assert.deepEqual(
      view.skills.map((skill) => skill.tested),
      expected.map((value) => value !== null),
      `untested after answer ${answer}`
    );
  }
});

test("the section starts on answer 5 with RAG selected", () => {
  assert.equal(DEFAULT_ANSWER, 5);
  assert.equal(DEFAULT_SKILL, "RAG");
  const view = knowledgeView(DEFAULT_ANSWER, DEFAULT_SKILL);
  assert.equal(view.answer.number, 5);
  assert.equal(view.answer.covered, "Discussed scaling the database.");
  assert.deepEqual(view.panel, {
    skill: "RAG",
    tested: true,
    value: "82%",
    text: EXPECTED_REASONS.RAG,
  });
  assert.deepEqual(
    view.skills.filter((skill) => skill.active).map((skill) => skill.id),
    ["RAG"]
  );
  assert.match(component, /useState\(DEFAULT_ANSWER\)/);
  assert.match(component, /useState\(DEFAULT_SKILL\)/);
});

test("selecting an answer moves the bars, the values and the lines", () => {
  const first = knowledgeView(1, "RAG");
  const last = knowledgeView(5, "RAG");
  assert.equal(first.skills[0].value, 62);
  assert.equal(last.skills[0].value, 88);
  assert.ok(last.edges[0].width > first.edges[0].width, "Python's line grows");
  assert.ok(last.edges[0].opacity > first.edges[0].opacity);
  assert.equal(first.edges[5].tested, false, "SQL's line is untested at answer 1");
  assert.equal(last.edges[5].tested, true);
  assert.equal(first.answer.covered, EXPECTED_COVERED[0]);
  assert.equal(last.answer.updates, "Python 88%, SQL 61%, System Design 45%");
  // The panel follows the answer too.
  assert.equal(knowledgeView(1, "RAG").panel.value, "58%");
  assert.equal(knowledgeView(2, "RAG").panel.value, "70%");
});

test("selecting a skill moves the highlight, its line and the panel together", () => {
  for (const skill of SKILLS) {
    const view = knowledgeView(5, skill.id);
    assert.deepEqual(
      view.skills.filter((item) => item.active).map((item) => item.id),
      [skill.id]
    );
    assert.deepEqual(
      view.edges.filter((item) => item.active).map((item) => item.id),
      [skill.id]
    );
    assert.equal(view.panel.skill, skill.id);
    assert.equal(view.panel.text, skill.reason);
  }
});

test("a skill with no evidence says so instead of a score", () => {
  for (const [answer, expected] of Object.entries(EXPECTED_VALUES)) {
    SKILLS.forEach((skill, index) => {
      const panel = panelFor(Number(answer), skill.id);
      if (expected[index] === null) {
        assert.deepEqual(panel, { skill: skill.id, tested: false, value: NOT_TESTED, text: NO_EVIDENCE });
      } else {
        assert.deepEqual(panel, {
          skill: skill.id,
          tested: true,
          value: `${expected[index]}%`,
          text: skill.reason,
        });
      }
    });
  }
});

test("unknown input falls back rather than breaking", () => {
  assert.equal(knowledgeView(9, "Nope").answer.number, 5);
  assert.equal(knowledgeView(9, "Nope").panel.skill, "Python");
});

test("announcements say what changed, or the skill's value and reason", () => {
  assert.equal(
    answerAnnouncement(3),
    "After answer 3. Walked through the API design. FastAPI 79%, Python 78%."
  );
  assert.equal(
    answerAnnouncement(1),
    "After answer 1. Described the PDF reader project. Python 62%, RAG 58%, LLMs 50%."
  );
  assert.equal(
    skillAnnouncement(5, "RAG"),
    "RAG, 82%. Explained retrieval well and corrected the chunk size answer."
  );
  assert.equal(skillAnnouncement(1, "SQL"), "SQL, not tested yet. No evidence yet, so it isn’t scored.");
});

function box(index: number) {
  const centre = SKILLS[index].centre;
  return {
    left: centre.x - NODE.w / 2,
    right: centre.x + NODE.w / 2,
    top: centre.y - NODE.h / 2,
    bottom: centre.y + NODE.h / 2,
  };
}

test("boxes fit inside the diagram, clear the core and never overlap", () => {
  const boxes = SKILLS.map((_, index) => box(index));
  for (const [i, a] of boxes.entries()) {
    assert.ok(a.left >= 0 && a.right <= VIEW.w && a.top >= 0 && a.bottom <= VIEW.h, `box ${i}`);
    const nx = Math.max(a.left, Math.min(CENTER.x, a.right));
    const ny = Math.max(a.top, Math.min(CENTER.y, a.bottom));
    assert.ok(Math.hypot(nx - CENTER.x, ny - CENTER.y) > CORE_RADIUS + 20, `box ${i} touches the core`);
    for (const [j, b] of boxes.entries()) {
      if (i < j) {
        const apart =
          a.right + 12 <= b.left ||
          b.right + 12 <= a.left ||
          a.bottom + 12 <= b.top ||
          b.bottom + 12 <= a.top;
        assert.ok(apart, `boxes ${i} and ${j} overlap or touch`);
      }
    }
  }
});

test("lines stop at the circle and the boxes, never running through either", () => {
  SKILLS.forEach((skill, index) => {
    const { from, to } = edgeEnds(index);
    for (let step = 0; step <= 200; step += 1) {
      const t = step / 200;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      assert.ok(Math.hypot(x - CENTER.x, y - CENTER.y) > CORE_RADIUS, `${skill.id} enters the circle`);
      SKILLS.forEach((_, other) => {
        const b = box(other);
        const inside = x > b.left && x < b.right && y > b.top && y < b.bottom;
        assert.ok(!inside, `${skill.id} line crosses box ${other}`);
      });
    }
    const b = box(index);
    const dx = Math.max(b.left - to.x, 0, to.x - b.right);
    const dy = Math.max(b.top - to.y, 0, to.y - b.bottom);
    assert.ok(Math.hypot(dx, dy) < 12, `${skill.id} stops short of its box`);
  });
});

test("answers and skills are real buttons with aria-pressed, hover, focus and click", () => {
  assert.doesNotMatch(component, /lp-graph/);
  assert.match(component, /<button[\s\S]*?type="button"/);
  assert.match(component, /aria-pressed=\{item\.number === view\.answer\.number\}/);
  assert.match(component, /aria-pressed=\{item\.active\}/);
  assert.match(component, /onClick=\{\(\) => pressAnswer\(item\.number\)\}/);
  assert.match(component, /event\.pointerType === "mouse"/);
  assert.match(component, /onPointerEnter=\{hover\(item\.id\)\}/);
  assert.match(component, /onFocus=\{\(\) => choose\(item\.id\)\}/);
  assert.match(component, /onClick=\{\(\) => press\(item\.id\)\}/);
  assert.match(component, /<svg[\s\S]*?aria-hidden="true"/);
  assert.match(component, /knowledgeView\(answer, skill\)/);
});

test("only a click or key press is announced, politely", () => {
  assert.match(component, /className="visually-hidden" role="status" aria-live="polite"/);
  const hover = component.slice(component.indexOf("const choose"), component.indexOf("return ("));
  // choose() and hover() select without speaking; say() is only reached from presses.
  const chooseAndHover = hover.replace(/const press[\s\S]*?\};\n/, "");
  assert.doesNotMatch(chooseAndHover, /say\(|setSpoken/);
  assert.match(component, /say\(answerAnnouncement\(number\)\)/);
  assert.match(component, /say\(skillAnnouncement\(answer, id\)\)/);
  assert.match(component, /\\u00a0/);
});

test("the representative note stays", () => {
  assert.match(component, /Representative concept map\./);
});

test("styles: filled bars, deeper gradient behind white text, focus, 44px, fixed heights, reduced motion", () => {
  // The bars use this module's classes, so landing.css cannot blank them.
  assert.match(css, /\.fill \{[^}]*background: var\(--lp-grad\)/);
  assert.match(css, /\.answer\[aria-pressed="true"\] \{[^}]*color: #fff;[^}]*background: linear-gradient\(100deg, #0e7490, #2563eb 48%, #7c3aed\)/);
  assert.match(css, /\.reasonValue\[data-tested="true"\] \{[^}]*color: #fff;[^}]*background: linear-gradient\(100deg, #0e7490, #2563eb 48%, #7c3aed\)/);
  assert.match(component, /stopColor="#0e7490"[\s\S]*stopColor="#2563eb"[\s\S]*stopColor="#7c3aed"/);
  assert.match(css, /\.core text \{\s*fill: #fff;/);
  assert.match(css, /cursor: pointer/);
  assert.match(css, /\.answer:focus-visible \{\s*outline: 2px solid/);
  assert.match(css, /\.skill:focus-visible \{\s*outline: 2px solid/);
  assert.match(css, /min-width: 44px/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /@media \(max-width: 699\.98px\)[\s\S]*min-height: 48px/);
  assert.match(css, /\.coveredLine \{\s*grid-area: 1 \/ 1;/);
  assert.match(css, /\.reason \{\s*grid-area: 1 \/ 1;/);
  assert.match(css, /visibility: hidden/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /transition: none/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*\.lp-js\) \.card:not\(\.visible\) \.fill/);
});
