/**
 * The "Interviewer brain" diagram on the landing page: its nine actions, an
 * illustrative example for each, and the geometry that places them.
 *
 * Kept free of React so the tests can check every action and every line.
 */

export interface BrainAction {
  /** Shown in capitals on the diagram. */
  id: string;
  /** What the candidate did that led to this action. */
  trigger: string;
  /** An example of the next question. */
  question: string;
}

export const BRAIN_ACTIONS: readonly BrainAction[] = [
  {
    id: "DEEPEN",
    trigger: "Gave a strong answer",
    question: "How does your index behave as it grows to a million rows?",
  },
  {
    id: "CLARIFY",
    trigger: "Gave a vague answer",
    question: "What do you mean by ‘optimised’? What changed exactly?",
  },
  {
    id: "CHALLENGE",
    trigger: "Said something incorrect",
    question: "Are you sure that’s the default? What happens when two writes overlap?",
  },
  {
    id: "INVESTIGATE CLAIM",
    trigger: "Resume says “cut latency by 40%”",
    question: "How did you measure that 40%?",
  },
  {
    id: "INCREASE DIFFICULTY",
    trigger: "Showed strong understanding",
    question: "Now design it for ten regions.",
  },
  {
    id: "DECREASE DIFFICULTY",
    trigger: "Struggled with the concept",
    question: "Let’s step back. What is an index for?",
  },
  {
    id: "EXPLORE RELATED",
    trigger: "Explained caching well",
    question: "How do you keep the cache and the database in sync?",
  },
  {
    id: "CHANGE TOPIC",
    trigger: "Said “I don’t know”",
    question: "Let’s move to your other project. Why did you choose FastAPI?",
  },
  {
    id: "CONCLUDE",
    trigger: "Covered the topic fully",
    question: "Last one on this: what would you do differently?",
  },
];

export const DEFAULT_ACTION = "INCREASE DIFFICULTY";

/* Geometry, in viewBox units. The HTML buttons are placed with the same
   numbers as percentages, so the lines meet them at every width. */
export const VIEW = { w: 1000, h: 540 };
export const CENTER = { x: 500, y: 270 };
export const CORE_RADIUS = 78;
const ORBIT = { x: 380, y: 205 };
export const NODE = { w: 224, h: 52 };
/** Space left between a line's end and the circle or box it points at. */
export const EDGE_GAP = 7;

export interface Point {
  x: number;
  y: number;
}

export function nodeCentre(index: number): Point {
  const angle = ((-90 + index * (360 / BRAIN_ACTIONS.length)) * Math.PI) / 180;
  return {
    x: round(CENTER.x + ORBIT.x * Math.cos(angle)),
    y: round(CENTER.y + ORBIT.y * Math.sin(angle)),
  };
}

/**
 * The line from the core to a box: it starts just outside the circle and ends
 * just outside the box, so it never crosses either one's text.
 */
export function edgeEnds(index: number): { from: Point; to: Point } {
  const node = nodeCentre(index);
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

export function findAction(id: string): BrainAction {
  return BRAIN_ACTIONS.find((action) => action.id === id) ?? BRAIN_ACTIONS[0];
}

/** Everything the diagram shows for one selected action. */
export function brainView(selected: string) {
  const action = findAction(selected);
  return {
    edges: BRAIN_ACTIONS.map((item, index) => ({
      id: item.id,
      ...edgeEnds(index),
      active: item.id === action.id,
    })),
    nodes: BRAIN_ACTIONS.map((item, index) => ({
      id: item.id,
      centre: nodeCentre(index),
      active: item.id === action.id,
    })),
    row: { trigger: action.trigger, action: action.id, question: action.question },
  };
}

/** What a screen reader hears after a click or key press. */
export function announcement(id: string): string {
  const action = findAction(id);
  return `${sentenceCase(action.id)}. ${action.trigger}. Next question: ${action.question}`;
}

function sentenceCase(text: string): string {
  return text.charAt(0) + text.slice(1).toLowerCase();
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
