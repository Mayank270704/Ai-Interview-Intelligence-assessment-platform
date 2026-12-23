import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BRAIN_ACTIONS,
  CENTER,
  CORE_RADIUS,
  DEFAULT_ACTION,
  NODE,
  VIEW,
  announcement,
  brainView,
  edgeEnds,
  nodeCentre,
} from "./brain-model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const component = readFileSync(join(here, "InterviewerBrain.tsx"), "utf8");
const css = readFileSync(join(here, "..", "..", "app", "landing.css"), "utf8");

const EXPECTED: Record<string, [string, string]> = {
  DEEPEN: ["Gave a strong answer", "How does your index behave as it grows to a million rows?"],
  CLARIFY: ["Gave a vague answer", "What do you mean by ‘optimised’? What changed exactly?"],
  CHALLENGE: [
    "Said something incorrect",
    "Are you sure that’s the default? What happens when two writes overlap?",
  ],
  "INVESTIGATE CLAIM": ["Resume says “cut latency by 40%”", "How did you measure that 40%?"],
  "INCREASE DIFFICULTY": ["Showed strong understanding", "Now design it for ten regions."],
  "DECREASE DIFFICULTY": ["Struggled with the concept", "Let’s step back. What is an index for?"],
  "EXPLORE RELATED": [
    "Explained caching well",
    "How do you keep the cache and the database in sync?",
  ],
  "CHANGE TOPIC": [
    "Said “I don’t know”",
    "Let’s move to your other project. Why did you choose FastAPI?",
  ],
  CONCLUDE: ["Covered the topic fully", "Last one on this: what would you do differently?"],
};

test("all nine actions have an example, in diagram order", () => {
  assert.deepEqual(
    BRAIN_ACTIONS.map((action) => action.id),
    Object.keys(EXPECTED)
  );
  for (const action of BRAIN_ACTIONS) {
    const [trigger, question] = EXPECTED[action.id];
    assert.equal(action.trigger, trigger, action.id);
    assert.equal(action.question, question, action.id);
  }
});

test("the diagram starts on Increase difficulty", () => {
  assert.equal(DEFAULT_ACTION, "INCREASE DIFFICULTY");
  const view = brainView(DEFAULT_ACTION);
  assert.equal(view.row.action, "INCREASE DIFFICULTY");
});

test("selecting an action moves the line, the box and the row together", () => {
  BRAIN_ACTIONS.forEach((action, index) => {
    const view = brainView(action.id);
    const litEdges = view.edges.filter((edge) => edge.active);
    const litNodes = view.nodes.filter((node) => node.active);
    assert.equal(litEdges.length, 1, action.id);
    assert.equal(litNodes.length, 1, action.id);
    assert.equal(litEdges[0].id, action.id);
    assert.equal(litNodes[0].id, action.id);
    assert.deepEqual(litEdges[0].to, edgeEnds(index).to);
    assert.deepEqual(litNodes[0].centre, nodeCentre(index));
    assert.deepEqual(view.row, {
      trigger: action.trigger,
      action: action.id,
      question: action.question,
    });
  });
});

test("an unknown action falls back to the first one rather than breaking", () => {
  assert.equal(brainView("NOPE").row.action, BRAIN_ACTIONS[0].id);
});

test("the announcement names the action, what happened and the next question", () => {
  assert.equal(
    announcement("CLARIFY"),
    "Clarify. Gave a vague answer. Next question: What do you mean by ‘optimised’? What changed exactly?"
  );
});

function box(index: number) {
  const centre = nodeCentre(index);
  return {
    left: centre.x - NODE.w / 2,
    right: centre.x + NODE.w / 2,
    top: centre.y - NODE.h / 2,
    bottom: centre.y + NODE.h / 2,
  };
}

test("boxes fit inside the diagram and never overlap", () => {
  const boxes = BRAIN_ACTIONS.map((_, index) => box(index));
  for (const [i, a] of boxes.entries()) {
    assert.ok(a.left >= 0 && a.right <= VIEW.w && a.top >= 0 && a.bottom <= VIEW.h, `box ${i}`);
    for (const [j, b] of boxes.entries()) {
      if (i < j) {
        const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
        assert.ok(apart, `boxes ${i} and ${j} overlap`);
      }
    }
  }
});

test("lines stop at the circle and the boxes, never running through either", () => {
  BRAIN_ACTIONS.forEach((action, index) => {
    const { from, to } = edgeEnds(index);
    for (let step = 0; step <= 200; step += 1) {
      const t = step / 200;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      assert.ok(Math.hypot(x - CENTER.x, y - CENTER.y) > CORE_RADIUS, `${action.id} enters the circle`);
      BRAIN_ACTIONS.forEach((_, other) => {
        const b = box(other);
        const inside = x > b.left && x < b.right && y > b.top && y < b.bottom;
        assert.ok(!inside, `${action.id} line crosses box ${other}`);
      });
    }
    // And it reaches close to its own box: within a few units of the border.
    const b = box(index);
    const dx = Math.max(b.left - to.x, 0, to.x - b.right);
    const dy = Math.max(b.top - to.y, 0, to.y - b.bottom);
    assert.ok(Math.hypot(dx, dy) < 12, `${action.id} stops short of its box`);
  });
});

test("the actions are real buttons with aria-pressed, hover, focus and click", () => {
  assert.doesNotMatch(component, /const ACTIVE\b/);
  assert.match(component, /useState\(DEFAULT_ACTION\)/);
  assert.match(component, /<button[\s\S]*?type="button"/);
  assert.match(component, /aria-pressed=\{node\.active\}/);
  assert.match(component, /onPointerEnter=/);
  assert.match(component, /onFocus=/);
  assert.match(component, /onClick=/);
  assert.match(component, /brainView\(selected\)/);
});

test("only a click or key press is announced, politely", () => {
  assert.match(component, /role="status" aria-live="polite"/);
  // Hover and focus select without speaking; press() is the only speaker.
  const hover = component.slice(component.indexOf("const hover"), component.indexOf("return ("));
  assert.doesNotMatch(hover, /setSpoken/);
  assert.match(component, /onClick=\{\(\) => press\(node\.id\)\}/);
  assert.match(component, /onFocus=\{\(\) => choose\(node\.id\)\}/);
});

test("the illustrative note stays", () => {
  assert.match(component, /Illustrative decision\./);
});

test("styles: pointer, focus ring, fixed-height row, 44px targets, reduced motion", () => {
  const brain = css.slice(css.indexOf("/* --- Interviewer brain"), css.indexOf("/* --- Assessment"));
  assert.match(brain, /cursor: pointer/);
  assert.match(brain, /\.lp-brain-node:focus-visible \{\s*outline: 2px solid/);
  assert.match(brain, /\.lp-brain-chain \{\s*grid-area: 1 \/ 1;/);
  assert.match(brain, /@media \(max-width: 699\.98px\)[\s\S]*min-height: 44px/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /lp-brain-edge-lit/);
});
