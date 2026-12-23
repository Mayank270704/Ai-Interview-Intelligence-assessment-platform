/**
 * "Your resume becomes part of the interview.": the three resume claims a
 * visitor can pick, the five steps each one goes through, and the timing of
 * the sequence that lights those steps one after another.
 *
 * Kept free of React so the tests can check every word and every delay.
 */

/**
 * The colour family of a claim's result, as the sample report (/sample) uses
 * it: "supported" is the report's green Supported tag, "neutral" its grey one.
 * The other two complete the report's vocabulary.
 */
export type ResultTone = "supported" | "uncertain" | "unsupported" | "neutral";

export interface ResumeClaim {
  id: string;
  /** The claim as it reads on the resume, and on its button. */
  claim: string;
  /** What the extraction picked out of it, e.g. "Skill claim" + "RAG, FAISS". */
  extracted: { kind: string; value: string };
  /** The interviewer action chosen for it. */
  action: string;
  /** The question it leads to, without quotation marks. */
  question: string;
  /** The verdict, in the report's own words. */
  result: string;
  tone: ResultTone;
}

export const RESUME_CLAIMS: readonly ResumeClaim[] = [
  {
    id: "pdf-reader",
    claim: "Built a RAG-based PDF Reader",
    extracted: { kind: "Skill claim", value: "RAG, FAISS" },
    action: "Investigate claim",
    question: "Why did you choose FAISS for retrieval?",
    result: "Supported",
    tone: "supported",
  },
  {
    id: "response-time",
    claim: "Cut API response time by 40%",
    extracted: { kind: "Number to check", value: "40%" },
    action: "Investigate claim",
    question: "How did you measure that 40%?",
    // SUPPORTED_AFTER_CORRECTION in services/interview/results.ts, shown with
    // the supported tone (app/results/InterviewRecord.tsx).
    result: "Supported after correction",
    tone: "supported",
  },
  {
    id: "database",
    claim: "Designed the database for 10,000 users",
    extracted: { kind: "Scale claim", value: "10,000 users" },
    action: "Challenge",
    question: "What breaks first at 10,000 users?",
    // The "not_verified" claim link in services/interview/feedback.ts: neutral.
    result: "Not verified",
    tone: "neutral",
  },
];

export const DEFAULT_CLAIM = "pdf-reader";

/** The selected claim, falling back to the first rather than breaking. */
export function resumeClaim(id: string): ResumeClaim {
  return RESUME_CLAIMS.find((claim) => claim.id === id) ?? RESUME_CLAIMS[0];
}

export type StepKind = "Resume" | "Extracted" | "Interview" | "Question" | "Result";

export const STEP_KINDS: readonly StepKind[] = [
  "Resume",
  "Extracted",
  "Interview",
  "Question",
  "Result",
];

export const STEP_COUNT = STEP_KINDS.length;

/** A step's text for one claim, as the page shows it (with typographic quotes). */
export function stepText(claim: ResumeClaim, kind: StepKind): string {
  switch (kind) {
    case "Resume":
      return `“${claim.claim}”`;
    case "Extracted":
      return `${claim.extracted.kind}: ${claim.extracted.value}`;
    case "Interview":
      return claim.action;
    case "Question":
      return `“${claim.question}”`;
    case "Result":
      return claim.result;
  }
}

/** All five steps of one claim, in order. */
export function claimSteps(claim: ResumeClaim): { kind: StepKind; text: string }[] {
  return STEP_KINDS.map((kind) => ({ kind, text: stepText(claim, kind) }));
}

/* --- The sequence ------------------------------------------------------------ */

/** Time between one step lighting and the next. */
export const STEP_INTERVAL_MS = 240;
/** How long a step takes to fade from dimmed to lit. */
export const STEP_FADE_MS = 240;

/** When each step starts to light, from the moment a claim is selected. */
export function lightTimes(): number[] {
  return STEP_KINDS.map((_, index) => index * STEP_INTERVAL_MS);
}

/** From selection until the last step is fully lit: about 1.2 seconds. */
export function sequenceDuration(): number {
  return (STEP_COUNT - 1) * STEP_INTERVAL_MS + STEP_FADE_MS;
}

/** How many steps are lit (from the top) at a moment in the sequence. */
export function litAt(elapsedMs: number): number {
  return lightTimes().filter((at) => at <= elapsedMs).length;
}

/**
 * What the live region says when a claim is pressed: "Cut API response time
 * by 40%. Investigate claim. Question: How did you measure that 40%? Result:
 * Supported after correction."
 */
export function announcement(id: string): string {
  const claim = resumeClaim(id);
  return `${claim.claim}. ${claim.action}. Question: ${claim.question} Result: ${claim.result}.`;
}
