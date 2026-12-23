/**
 * The "Watch your knowledge state evolve." skill map on the landing page: the
 * seven skills, what each of the five answers added, the reason behind every
 * score, and the geometry that places the boxes and the lines.
 *
 * Kept free of React so the tests can check every value and every line.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Skill {
  id: string;
  /** Centre of the box, in viewBox units. */
  centre: Point;
  /** Why the skill has its score, shown in the panel and announced. */
  reason: string;
}

/* Geometry, in viewBox units. The HTML buttons are placed with the same
   numbers as percentages, so the lines meet them at every width. */
export const VIEW = { w: 900, h: 480 };
export const CENTER: Point = { x: 450, y: 240 };
export const CORE_RADIUS = 58;
export const NODE = { w: 200, h: 70 };
/** Space left between a line's end and the circle or box it points at. */
export const EDGE_GAP = 7;

export const SKILLS: readonly Skill[] = [
  {
    id: "Python",
    centre: { x: 150, y: 80 },
    reason: "Clear on structure, testing and error handling.",
  },
  {
    id: "RAG",
    centre: { x: 450, y: 52 },
    reason: "Explained retrieval well and corrected the chunk size answer.",
  },
  {
    id: "LLMs",
    centre: { x: 750, y: 80 },
    reason: "Good on prompts. Less clear on model limits.",
  },
  {
    id: "FastAPI",
    centre: { x: 112, y: 240 },
    reason: "Explained validation and async routes with a real example.",
  },
  {
    id: "Vector Databases",
    centre: { x: 788, y: 240 },
    reason: "Knew why FAISS fits. Did not cover index growth.",
  },
  {
    id: "SQL",
    centre: { x: 180, y: 404 },
    reason: "Correct on joins. Unsure about indexes.",
  },
  {
    id: "System Design",
    centre: { x: 720, y: 404 },
    reason: "Struggled with scaling. Asked again next time.",
  },
];

export interface Answer {
  number: number;
  /** What the answer covered, shown under the answer buttons. */
  covered: string;
  /** The scores this answer set, in the order they are read out. */
  updates: readonly (readonly [string, number])[];
}

export const ANSWERS: readonly Answer[] = [
  {
    number: 1,
    covered: "Described the PDF reader project.",
    updates: [
      ["Python", 62],
      ["RAG", 58],
      ["LLMs", 50],
    ],
  },
  {
    number: 2,
    covered: "Explained why FAISS was chosen.",
    updates: [
      ["RAG", 70],
      ["Vector Databases", 68],
    ],
  },
  {
    number: 3,
    covered: "Walked through the API design.",
    updates: [
      ["FastAPI", 79],
      ["Python", 78],
    ],
  },
  {
    number: 4,
    covered: "Fixed an earlier mistake about chunk size.",
    updates: [
      ["RAG", 82],
      ["LLMs", 74],
    ],
  },
  {
    number: 5,
    covered: "Discussed scaling the database.",
    updates: [
      ["Python", 88],
      ["SQL", 61],
      ["System Design", 45],
    ],
  },
];

export const DEFAULT_ANSWER = 5;
export const DEFAULT_SKILL = "RAG";
export const NOT_TESTED = "Not tested yet";
export const NO_EVIDENCE = "No evidence yet, so it isn’t scored.";

export function findAnswer(number: number): Answer {
  return ANSWERS.find((answer) => answer.number === number) ?? ANSWERS[ANSWERS.length - 1];
}

export function findSkill(id: string): Skill {
  return SKILLS.find((skill) => skill.id === id) ?? SKILLS[0];
}

/**
 * Every skill's score after the given answer: each answer keeps the scores of
 * the answers before it. A skill with no evidence yet is null, not zero.
 */
export function valuesAfter(number: number): Record<string, number | null> {
  const last = findAnswer(number).number;
  const values: Record<string, number | null> = {};
  for (const skill of SKILLS) {
    values[skill.id] = null;
  }
  for (const answer of ANSWERS) {
    if (answer.number > last) {
      break;
    }
    for (const [id, value] of answer.updates) {
      values[id] = value;
    }
  }
  return values;
}

/** "Python 88%, SQL 61%, System Design 45%" */
export function updatesText(answer: Answer): string {
  return answer.updates.map(([id, value]) => `${id} ${value}%`).join(", ");
}

/**
 * The line from the core to a box: it starts just outside the circle and ends
 * just outside the box, so it never crosses either one's text.
 */
export function edgeEnds(index: number): { from: Point; to: Point } {
  const node = SKILLS[index].centre;
  const dx = node.x - CENTER.x;
  const dy = node.y - CENTER.y;
  const length = Math.hypot(dx, dy);
  const ux = dx / length;
  const uy = dy / length;

  const start = CORE_RADIUS + EDGE_GAP;
  // Distance from the box centre to its border along the line.
  const toBorder = Math.min(
    ux === 0 ? Infinity : NODE.w / 2 / Math.abs(ux),
    uy === 0 ? Infinity : NODE.h / 2 / Math.abs(uy)
  );
  const end = length - toBorder - EDGE_GAP;

  return {
    from: { x: round(CENTER.x + ux * start), y: round(CENTER.y + uy * start) },
    to: { x: round(CENTER.x + ux * end), y: round(CENTER.y + uy * end) },
  };
}

/**
 * How strongly a line is drawn: thicker and more opaque as the evidence grows.
 * A skill with no evidence keeps a thin, faint, dashed line.
 */
export function edgeWeight(value: number | null): { width: number; opacity: number } {
  if (value === null) {
    return { width: 1.2, opacity: 0.45 };
  }
  return { width: round(1.4 + (2.6 * value) / 100), opacity: round(0.3 + (0.6 * value) / 100) };
}

/** Everything the skill map shows for one selected answer and skill. */
export function knowledgeView(answerNumber: number, skillId: string) {
  const answer = findAnswer(answerNumber);
  const selected = findSkill(skillId);
  const values = valuesAfter(answer.number);
  const updated = new Set(answer.updates.map(([id]) => id));

  return {
    answer: { number: answer.number, covered: answer.covered, updates: updatesText(answer) },
    skills: SKILLS.map((skill) => ({
      id: skill.id,
      centre: skill.centre,
      value: values[skill.id],
      tested: values[skill.id] !== null,
      updated: updated.has(skill.id),
      active: skill.id === selected.id,
    })),
    edges: SKILLS.map((skill, index) => ({
      id: skill.id,
      ...edgeEnds(index),
      ...edgeWeight(values[skill.id]),
      tested: values[skill.id] !== null,
      active: skill.id === selected.id,
    })),
    panel: panelFor(answer.number, selected.id),
  };
}

/** The panel inside the card: the skill, its score and why. */
export function panelFor(answerNumber: number, skillId: string) {
  const skill = findSkill(skillId);
  const value = valuesAfter(answerNumber)[skill.id];
  return {
    skill: skill.id,
    tested: value !== null,
    value: value === null ? NOT_TESTED : `${value}%`,
    text: value === null ? NO_EVIDENCE : skill.reason,
  };
}

/** What a screen reader hears after pressing an answer button. */
export function answerAnnouncement(answerNumber: number): string {
  const answer = findAnswer(answerNumber);
  return `After answer ${answer.number}. ${answer.covered} ${updatesText(answer)}.`;
}

/** What a screen reader hears after pressing a skill. */
export function skillAnnouncement(answerNumber: number, skillId: string): string {
  const panel = panelFor(answerNumber, skillId);
  return panel.tested
    ? `${panel.skill}, ${panel.value}. ${panel.text}`
    : `${panel.skill}, not tested yet. ${panel.text}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
