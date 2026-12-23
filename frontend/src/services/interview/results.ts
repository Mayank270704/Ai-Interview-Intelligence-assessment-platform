/**
 * Results page: what the assessment's numbers mean, and how to recover when
 * loading or generating it fails. Written from the backend's implementation:
 *
 * - backend/app/ai/assessment/scorer.py: the AI interviewer labels each answer
 *   (for example technical correctness "strong", "moderate", "partial" or
 *   "weak"). Fixed tables turn the labels into points; each answer counts in
 *   proportion to how confidently it could be judged
 *   (backend/app/ai/evaluation_engine/evaluator.py), never less for being
 *   wrong; the overall score is the plain average of the dimension scores. A
 *   resume claim supported only after an answer contradicted it scores at most
 *   CORRECTED_CLAIM_CAP.
 * - backend/app/ai/assessment/generator.py: strengths, weaknesses and the
 *   summary are written from the final scores and each concept's latest state,
 *   by the AI model, or from a fixed template when that call fails or takes
 *   longer than about 25 seconds. The response does not say which, so the page
 *   never claims either. A concept a later answer got right is never a weakness.
 * - backend/app/api/v1/interviews.py: one stored assessment per interview,
 *   created when the interview is completed; GET answers 404 until it exists
 *   (for example when that automatic attempt failed); POST needs a completed
 *   interview (409) and at least one evaluated answer (422), and returns the
 *   stored one if it exists.
 *
 * Nothing here computes, estimates or adjusts a score.
 */

import type { ClaimVerification, ConceptState, FinalAssessment } from "@/services/api/types";

/* --- Dimensions ------------------------------------------------------------ */

export type DimensionKey =
  | "technical_knowledge"
  | "knowledge_depth"
  | "problem_solving"
  | "communication"
  | "resume_claim_accuracy";

export interface Dimension {
  key: DimensionKey;
  label: string;
  /** What the score measures, in the scorer's own terms. */
  measures: string;
}

/** Rubric order, fixed so every report reads the same way. */
export const DIMENSIONS: readonly Dimension[] = [
  {
    key: "technical_knowledge",
    label: "Technical knowledge",
    measures: "How technically correct your answers were judged to be.",
  },
  {
    key: "knowledge_depth",
    label: "Knowledge depth",
    measures: "How deep your technical explanations went.",
  },
  {
    key: "problem_solving",
    label: "Problem solving",
    measures: "The quality of the reasoning in your answers.",
  },
  {
    key: "communication",
    label: "Communication",
    measures:
      "How complete your answers were and how relevant they were to each question, averaged. It doesn't measure speaking fluency, accent or delivery.",
  },
  {
    key: "resume_claim_accuracy",
    label: "Resume claim accuracy",
    measures: "How well your answers supported the resume claims the interviewer investigated.",
  },
];

export interface DimensionResult {
  dimension: Dimension;
  /** null: not assessed (only resume claim accuracy can be). */
  value: number | null;
}

export function dimensionResults(assessment: FinalAssessment): DimensionResult[] {
  return DIMENSIONS.map((dimension) => ({ dimension, value: assessment[dimension.key] }));
}

/** How many dimensions the overall score averages: four, or five when claims were assessed. */
export function averagedDimensionCount(assessment: FinalAssessment): number {
  return assessment.resume_claim_accuracy === null ? 4 : 5;
}

export const CLAIM_NOT_ASSESSED =
  "Not assessed: the interviewer didn't ask about any of your resume claims directly, so there's no evidence to score.";

/* --- Plain sentences only ---------------------------------------------------- */

/*
 * The backend never writes its stored fields into the report (assessment/plain_text.py),
 * but reports saved before that rule may contain lines such as
 * "status=uncertain, confidence=low". The same check keeps them off the page.
 */
const FIELD_NAMES =
  "latest\\s+status|status|confidence|relationship|completeness|answer_relevance|relevance" +
  "|technical_correctness|reasoning_quality|technical_depth|claim_id|resume_claim_id" +
  "|target_concept|evaluation_focus";
const KEY_VALUE = /\b[A-Za-z_]{3,}\s*=\s*[A-Za-z]/;
const FIELD_LABEL = new RegExp(`\\b(?:${FIELD_NAMES})\\s*:`, "i");
const INTERNAL_TOKENS =
  /\b(?:off_topic|partially_correct|not_verified|general_response|DEEPEN|CLARIFY|CHALLENGE|INCREASE_DIFFICULTY|DECREASE_DIFFICULTY|INVESTIGATE_CLAIM|EXPLORE_RELATED_CONCEPT|CHANGE_TOPIC|CONCLUDE_TOPIC)\b/;

/** Whether the text shows a stored field or value instead of a plain sentence. */
export function hasInternalFields(text: string): boolean {
  return KEY_VALUE.test(text) || FIELD_LABEL.test(text) || INTERNAL_TOKENS.test(text);
}

/** The report lines written as plain sentences, in order. */
export function plainItems(items: readonly string[]): string[] {
  return items.map((item) => item.trim()).filter((item) => item !== "" && !hasInternalFields(item));
}

/* --- Methodology, stated exactly ------------------------------------------- */

/** Points each technical-correctness label is worth (scorer._TECHNICAL_CORRECTNESS_SCALE). */
export const EXAMPLE_LABEL_POINTS: readonly [string, number][] = [
  ["strong", 100],
  ["moderate", 65],
  ["partial", 40],
  ["weak", 15],
];

/** How much an answer counts, by the confidence of its evaluation (scorer._CONFIDENCE_WEIGHT). */
export const CONFIDENCE_WEIGHTS: readonly [string, number][] = [
  ["high", 1],
  ["medium", 0.7],
  ["low", 0.4],
];

/** The most a resume claim can score once an answer contradicted it (scorer.CORRECTED_CLAIM_CAP). */
export const CORRECTED_CLAIM_CAP = 65;

/* --- Interview evidence ----------------------------------------------------- */

export type ConceptTone = "supported" | "uncertain" | "unsupported" | "neutral";

/** The interviewer's judgement of one concept, from its recorded flags. */
export function conceptJudgement(concept: ConceptState): { tone: ConceptTone; label: string } {
  if (concept.incorrect) {
    return { tone: "unsupported", label: "Explained incorrectly" };
  }
  if (concept.demonstrated && concept.recovered) {
    return { tone: "supported", label: "Recovered after a follow-up" };
  }
  if (concept.demonstrated) {
    return { tone: "supported", label: "Demonstrated" };
  }
  if (concept.missing) {
    return { tone: "uncertain", label: "Not demonstrated" };
  }
  return { tone: "neutral", label: "Discussed" };
}

export const SUPPORTED_AFTER_CORRECTION = "Supported after correction";
export const NOT_TESTED = "Not tested";

/** A claim that only came up in an answer, never asked about directly: never shown as supported, never scored. */
export function isUntestedClaim(claim: ClaimVerification): boolean {
  return claim.tested === false;
}

/** A claim an answer contradicted and a later answer supported: scored at most CORRECTED_CLAIM_CAP. */
export function isSupportedAfterCorrection(claim: ClaimVerification): boolean {
  return claim.status === "supported" && claim.contradicted === true;
}

export function confidenceLabel(confidence: string): string {
  const value = confidence.trim().toLowerCase();
  return value ? `${value.charAt(0).toUpperCase()}${value.slice(1)} confidence` : "Confidence not recorded";
}

/* --- Loading and generating ------------------------------------------------- */

function statusOf(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    return error.status;
  }
  return null;
}

/**
 * Loading the stored assessment: a 404 means none has been generated yet (the
 * page offers to generate it); anything else is a real failure to retry, not a
 * reason to show the Generate button.
 */
export function assessmentLoadOutcome(error: unknown): "none" | "failed" {
  return statusOf(error) === 404 ? "none" : "failed";
}

/**
 * Wording for a failed load (the interview or its stored assessment). The
 * shared API client words every 502 as "The AI service didn't respond", which
 * is wrong for reading a saved record.
 */
export function loadErrorMessage(error: unknown, what: "report" | "assessment"): string {
  const status = statusOf(error);
  if (status === 0 && error instanceof Error && error.message) {
    return error.message;
  }
  if (status === 403) {
    return "This interview isn't in your account.";
  }
  return what === "report"
    ? "The report couldn't be loaded right now. Try again in a moment."
    : "Your saved assessment couldn't be loaded right now. Try again in a moment.";
}

export interface GenerateAdvice {
  title: string;
  message: string;
  /** Whether trying again could help. */
  retryable: boolean;
}

/** Which request failed: ending the interview, or creating the assessment. */
export type GenerateStage = "complete" | "assess";

export function generateErrorAdvice(error: unknown, stage: GenerateStage = "assess"): GenerateAdvice {
  const status = statusOf(error);
  if (status === 0 && stage === "complete") {
    // The interview may or may not have ended; trying again is still safe,
    // because an already-ended interview carries straight on to the assessment.
    return {
      title: "The connection dropped",
      message:
        "We couldn't confirm whether your interview was ended. Try again: if it has already ended, your assessment will still be generated.",
      retryable: true,
    };
  }
  if (status === 422) {
    return {
      title: "There's nothing to assess yet",
      message: "None of your answers has an evaluation to score. An assessment needs at least one evaluated answer.",
      retryable: false,
    };
  }
  if (status === 409) {
    return {
      title: "This interview can't be assessed in its current state",
      message: "It has to be completed before it can be assessed, and it couldn't be completed. Reload the page to check its state.",
      retryable: false,
    };
  }
  if (status === 404) {
    return {
      title: "The interview couldn't be found",
      message: "It may have been removed, or it isn't in your account.",
      retryable: false,
    };
  }
  if (status === 0) {
    return {
      title: "The connection dropped",
      message: "We couldn't confirm whether your assessment was created. Try again: if it already exists, it will simply be shown.",
      retryable: true,
    };
  }
  return {
    title: "Your assessment wasn't generated",
    message:
      error instanceof Error && error.message
        ? `${error.message} Trying again is safe: an assessment that already exists is shown, not created twice.`
        : "Trying again is safe: an assessment that already exists is shown, not created twice.",
    retryable: true,
  };
}

/* --- Formatting ------------------------------------------------------------- */

/** "5 December 2026"; null for a missing or unreadable timestamp. */
export function formatDate(iso: string | null | undefined, locale = "en-GB"): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
