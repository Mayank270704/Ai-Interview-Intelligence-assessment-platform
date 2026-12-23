/**
 * The "Interview loop" on the landing page: its six steps, the one illustrative
 * story they tell, and the pure maths that turns scroll position into a step.
 *
 * Kept free of React and the DOM so the tests can check every step and every
 * boundary.
 */

export type StoryKind = "quote" | "text" | "decision";

export interface PipelineStep {
  /** Shown in the list on the left. */
  label: string;
  /** What the step does, under the label. */
  sub: string;
  /** This step's part of the illustrative story, shown on the right. */
  story: string;
  /** How the story is set: a spoken quote, a plain finding or a decision. */
  kind: StoryKind;
}

export const PIPELINE_STEPS: readonly PipelineStep[] = [
  {
    label: "Candidate Answer",
    sub: "Text, voice or video",
    story: "“I split the PDF into chunks and used FAISS to search.”",
    kind: "quote",
  },
  {
    label: "Answer Intelligence",
    sub: "Correctness, reasoning, depth, relevance",
    story: "Correct, but moderate depth. No chunk size given.",
    kind: "text",
  },
  {
    label: "Knowledge State",
    sub: "Concept confidence and evidence",
    story: "Vector search: demonstrated. Chunking: needs evidence.",
    kind: "text",
  },
  {
    label: "Interviewer Brain",
    sub: "Chooses the next action",
    story: "The gap is chunking, so stay on this topic.",
    kind: "text",
  },
  {
    label: "AI Decision",
    sub: "Deepen, clarify, challenge, investigate…",
    story: "DEEPEN",
    kind: "decision",
  },
  {
    label: "Next Question",
    sub: "Generated from the decision",
    story: "“How did you choose the chunk size, and what happens if it’s too big?”",
    kind: "quote",
  },
];

export const STEP_COUNT = PIPELINE_STEPS.length;
export const LAST_STEP = STEP_COUNT - 1;

/**
 * When the section pins. Wide and tall enough for both columns to sit in one
 * screen, and only when motion is welcome. The CSS module repeats this query
 * (CSS cannot import it); a test keeps the two in step.
 */
export const PINNED_QUERY =
  "(min-width: 900px) and (min-height: 700px) and (prefers-reduced-motion: no-preference)";
export const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

/** Where a step's click lands inside its share of the pinned scroll. */
const LANDING_OFFSET = 0.15;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Anything that is not a finite number counts as the start. */
function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Pinned mode: how far through the pinned scroll the page is, 0 to 1.
 *
 * `scrolled` is how far the track's top edge has passed the top of the
 * screen, which is where a link to the section lands; `distance` is how much
 * further the page scrolls before the panel lets go (the track height minus
 * the panel and the header). The panel sticks a header's height earlier, at
 * progress 0, so the first step is already in place when the link lands.
 */
export function pinnedProgress(scrolled: number, distance: number): number {
  if (!(distance > 0)) {
    return 0;
  }
  return clamp(finite(scrolled) / distance, 0, 1);
}

/**
 * Pinned mode: the scroll is split into six equal shares, one per step.
 * 0 is step 1; each boundary k/6 starts step k+1; 1 is step 6.
 */
export function stepFromProgress(progress: number): number {
  const p = clamp(finite(progress), 0, 1);
  return Math.min(LAST_STEP, Math.floor(p * STEP_COUNT + 1e-9));
}

/**
 * Pinned mode: how much of the line is filled, 0 to 1 (1 reaches step 6).
 * The line reaches step k exactly when step k becomes current, then stays
 * full for the whole of the last share.
 */
export function fillFromProgress(progress: number): number {
  const p = clamp(finite(progress), 0, 1);
  return clamp((p * STEP_COUNT) / LAST_STEP, 0, 1);
}

/** Which step a line filled this far has reached: the last node it touches. */
export function stepFromFill(fill: number): number {
  const f = clamp(finite(fill), 0, 1);
  return Math.min(LAST_STEP, Math.floor(f * LAST_STEP + 1e-9));
}

/**
 * Unpinned mode: the line follows the middle of the screen. `marker` is the
 * screen's middle; `first` and `last` are the centres of the first and last
 * step numbers, all in the same coordinates.
 */
export function fillFromMarker(marker: number, first: number, last: number): number {
  const span = last - first;
  if (!(span > 0)) {
    return marker >= first ? 1 : 0;
  }
  return clamp(finite((marker - first) / span), 0, 1);
}

/** Pinned mode: where to scroll, as a progress value, to show a step. */
export function progressForStep(step: number): number {
  const index = clamp(Math.round(finite(step)), 0, LAST_STEP);
  if (index === 0) {
    return 0;
  }
  return (index + LANDING_OFFSET) / STEP_COUNT;
}

/** Each step relative to the current one, for styling. */
export function stepState(index: number, current: number): "done" | "current" | "upcoming" {
  if (index === current) {
    return "current";
  }
  return index < current ? "done" : "upcoming";
}
