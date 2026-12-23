import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CLAIM_NOT_ASSESSED,
  CONFIDENCE_WEIGHTS,
  CORRECTED_CLAIM_CAP,
  DIMENSIONS,
  EXAMPLE_LABEL_POINTS,
  assessmentLoadOutcome,
  averagedDimensionCount,
  conceptJudgement,
  confidenceLabel,
  dimensionResults,
  formatDate,
  generateErrorAdvice,
  hasInternalFields,
  plainItems,
  isSupportedAfterCorrection,
  loadErrorMessage,
  plural,
  SUPPORTED_AFTER_CORRECTION,
  NOT_TESTED,
  isUntestedClaim,
} from "./results.ts";

const apiError = (status: number, message = "client message") => Object.assign(new Error(message), { status });

const assessment = (claim: number | null) => ({
  interview_id: "i1",
  overall_score: 70,
  technical_knowledge: 80,
  knowledge_depth: 60,
  problem_solving: 70,
  communication: 75,
  resume_claim_accuracy: claim,
  strengths: [],
  weaknesses: [],
  summary: "",
  turns_assessed: 3,
  created_at: null,
});

test("dimensions follow the scorer's fixed order and read values as returned", () => {
  assert.deepEqual(DIMENSIONS.map((d) => d.key), [
    "technical_knowledge",
    "knowledge_depth",
    "problem_solving",
    "communication",
    "resume_claim_accuracy",
  ]);
  assert.deepEqual(dimensionResults(assessment(55)).map((r) => r.value), [80, 60, 70, 75, 55]);
});

test("claim accuracy null stays null: not assessed, never scored as zero", () => {
  const claim = dimensionResults(assessment(null)).find((r) => r.dimension.key === "resume_claim_accuracy");
  assert.equal(claim?.value, null);
  assert.match(CLAIM_NOT_ASSESSED, /^Not assessed/);
  assert.match(CLAIM_NOT_ASSESSED, /directly/);
});

test("stored field names never reach the report", () => {
  for (const raw of [
    "Built a FAISS index: status=uncertain, confidence=low",
    "status: unsupported",
    "Confidence: low",
    "The answer was off_topic.",
    "INVESTIGATE_CLAIM on the CNN project.",
  ]) {
    assert.equal(hasInternalFields(raw), true, raw);
  }
  for (const plain of [
    "Explained how chunk size affects retrieval.",
    "Used top-k retrieval with k=5 and batch_size=32.",
    "Idempotency: recovered after a follow-up.",
  ]) {
    assert.equal(hasInternalFields(plain), false, plain);
  }
  assert.deepEqual(
    plainItems(["Could not explain the index choice.", "Built a FAISS index: status=uncertain, confidence=low", " "]),
    ["Could not explain the index choice."],
  );
});

test("the overall score averages four dimensions, or five when claims were assessed", () => {
  assert.equal(averagedDimensionCount(assessment(null)), 4);
  assert.equal(averagedDimensionCount(assessment(0)), 5);
});

test("communication is described as completeness and relevance, not fluency", () => {
  const communication = DIMENSIONS.find((d) => d.key === "communication")!;
  assert.match(communication.measures, /complete/);
  assert.match(communication.measures, /relevant/);
  assert.match(communication.measures, /doesn't measure speaking fluency/);
});

test("methodology numbers match the backend scorer's tables", () => {
  assert.deepEqual(CONFIDENCE_WEIGHTS, [["high", 1], ["medium", 0.7], ["low", 0.4]]);
  assert.deepEqual(EXAMPLE_LABEL_POINTS, [["strong", 100], ["moderate", 65], ["partial", 40], ["weak", 15]]);
});

test("concept judgements come only from the recorded flags, incorrect first", () => {
  const c = (flags: Partial<{ demonstrated: boolean; missing: boolean; incorrect: boolean }>) => ({
    concept: "x",
    confidence: "medium" as const,
    demonstrated: false,
    missing: false,
    incorrect: false,
    ...flags,
  });
  assert.deepEqual(conceptJudgement(c({ incorrect: true, demonstrated: true })), { tone: "unsupported", label: "Explained incorrectly" });
  assert.deepEqual(conceptJudgement(c({ demonstrated: true })), { tone: "supported", label: "Demonstrated" });
  assert.deepEqual(conceptJudgement(c({ missing: true })), { tone: "uncertain", label: "Not demonstrated" });
  assert.deepEqual(conceptJudgement(c({})), { tone: "neutral", label: "Discussed" });
});

test("a concept answered wrongly and then correctly reads as recovered, never as not demonstrated", () => {
  const c = (flags: Partial<{ demonstrated: boolean; missing: boolean; incorrect: boolean; recovered: boolean }>) => ({
    concept: "idempotency",
    confidence: "high" as const,
    demonstrated: false,
    missing: false,
    incorrect: false,
    ...flags,
  });
  assert.deepEqual(conceptJudgement(c({ demonstrated: true, recovered: true })), {
    tone: "supported",
    label: "Recovered after a follow-up",
  });
  // Wrong again after recovering: the latest state wins.
  assert.deepEqual(conceptJudgement(c({ demonstrated: true, recovered: true, incorrect: true })), {
    tone: "unsupported",
    label: "Explained incorrectly",
  });
  // Older records have no recovered flag at all.
  assert.deepEqual(conceptJudgement(c({ demonstrated: true })), { tone: "supported", label: "Demonstrated" });
});

test("a contradicted claim that a later answer supported is labelled as supported after correction", () => {
  const claim = (status: "supported" | "unsupported" | "uncertain", contradicted?: boolean) => ({
    claim_id: "c1",
    claim_text: "Built a payments API",
    status,
    confidence: "medium" as const,
    contradicted,
  });
  assert.equal(SUPPORTED_AFTER_CORRECTION, "Supported after correction");
  assert.equal(isSupportedAfterCorrection(claim("supported", true)), true);
  assert.equal(isSupportedAfterCorrection(claim("unsupported", true)), false);
  assert.equal(isSupportedAfterCorrection(claim("supported", false)), false);
  assert.equal(isSupportedAfterCorrection(claim("supported")), false);
});

test("the corrected-claim cap matches the scorer", () => {
  assert.equal(CORRECTED_CLAIM_CAP, 65);
});

test("confidence wording", () => {
  assert.equal(confidenceLabel("high"), "High confidence");
  assert.equal(confidenceLabel(" LOW "), "Low confidence");
  assert.equal(confidenceLabel(""), "Confidence not recorded");
});

test("loading the assessment: only a 404 means 'not generated yet'", () => {
  assert.equal(assessmentLoadOutcome(apiError(404)), "none");
  for (const status of [0, 401, 403, 500, 502, 503]) {
    assert.equal(assessmentLoadOutcome(apiError(status)), "failed", String(status));
  }
  assert.equal(assessmentLoadOutcome(new Error("x")), "failed");
});

test("load failures get record-appropriate wording, never 'the AI service'", () => {
  assert.doesNotMatch(loadErrorMessage(apiError(502, "The AI service didn't respond in time."), "report"), /AI service/);
  assert.match(loadErrorMessage(apiError(502), "assessment"), /saved assessment couldn't be loaded/);
  assert.equal(loadErrorMessage(apiError(0, "Unable to reach the server."), "report"), "Unable to reach the server.");
  assert.match(loadErrorMessage(apiError(403), "report"), /isn't in your account/);
});

test("generation errors: 422, 409 and 404 are not retryable; network and server errors are", () => {
  assert.equal(generateErrorAdvice(apiError(422)).retryable, false);
  assert.match(generateErrorAdvice(apiError(422)).message, /at least one evaluated answer/);
  assert.equal(generateErrorAdvice(apiError(409)).retryable, false);
  assert.equal(generateErrorAdvice(apiError(404)).retryable, false);
  assert.equal(generateErrorAdvice(apiError(0)).retryable, true);
  assert.equal(generateErrorAdvice(apiError(500, "Something went wrong on our end.")).retryable, true);
  assert.match(generateErrorAdvice(apiError(502)).message, /not created twice/);
});

test("a network failure names the step that failed: ending the interview or creating the assessment", () => {
  const ending = generateErrorAdvice(apiError(0), "complete");
  assert.equal(ending.retryable, true);
  assert.equal(ending.title, "The connection dropped");
  assert.match(ending.message, /couldn't confirm whether your interview was ended/);
  assert.doesNotMatch(ending.message, /assessment was created/);

  // The assessment step (and the default) keeps its existing wording.
  const creating = generateErrorAdvice(apiError(0), "assess");
  assert.deepEqual(creating, generateErrorAdvice(apiError(0)));
  assert.equal(
    creating.message,
    "We couldn't confirm whether your assessment was created. Try again: if it already exists, it will simply be shown."
  );

  // Only the network case depends on the step; other errors read the same either way.
  for (const status of [404, 409, 422, 500, 502]) {
    assert.deepEqual(generateErrorAdvice(apiError(status), "complete"), generateErrorAdvice(apiError(status)), `status ${status}`);
  }
});

test("dates: readable, and missing or invalid timestamps give null", () => {
  assert.equal(formatDate("2026-12-05T10:00:00Z"), "5 December 2026");
  assert.equal(formatDate(null), null);
  assert.equal(formatDate("not a date"), null);
});

test("plural", () => {
  assert.equal(plural(1, "answer", "answers"), "1 answer");
  assert.equal(plural(0, "answer", "answers"), "0 answers");
  assert.equal(plural(3, "answer", "answers"), "3 answers");
});

test("a claim no answer tested reads as not tested, never as supported", () => {
  const base = { claim_id: "c1", claim_text: "Used Spark", status: "uncertain" as const, confidence: "low" as const };
  assert.equal(isUntestedClaim({ ...base, tested: false }), true);
  assert.equal(isUntestedClaim({ ...base, tested: true }), false);
  assert.equal(isUntestedClaim(base), false, "older records without the field keep their status label");
  assert.equal(NOT_TESTED, "Not tested");
});
