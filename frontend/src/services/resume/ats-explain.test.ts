import assert from "node:assert/strict";
import { test } from "node:test";

import {
  JOB_DESCRIPTION_MAX,
  SIGNALS,
  affectedTextIsResumeQuote,
  atsErrorKind,
  atsErrorMessage,
  diagnosticGroup,
  diagnosticIsScored,
  isNoGapsSuggestion,
  parseSectionFeedback,
  suggestionReason,
  validateJobDescription,
} from "./ats-explain.ts";

const apiError = (status: number, message = "client message") => Object.assign(new Error(message), { status });

test("each mode describes exactly the five signals the backend averages", () => {
  assert.deepEqual(SIGNALS.readiness.map((s) => s.key), ["sections", "skills", "experience", "projects", "impact"]);
  assert.deepEqual(SIGNALS.jd_match.map((s) => s.key), ["sections", "keywords", "experience", "projects", "impact"]);
});

test("job description length mirrors the server's 20,000-character limit, after trimming", () => {
  assert.equal(validateJobDescription(""), null);
  assert.equal(validateJobDescription("x".repeat(JOB_DESCRIPTION_MAX)), null);
  assert.equal(validateJobDescription(`  ${"x".repeat(JOB_DESCRIPTION_MAX)}  `), null);
  assert.match(validateJobDescription("x".repeat(JOB_DESCRIPTION_MAX + 1)) ?? "", /20,001 characters\. The limit is 20,000/);
});

test("section feedback splits into present and missing, keeping unknown lines", () => {
  const parsed = parseSectionFeedback([
    "Professional summary section present.",
    "Contact details section present.",
    "Missing or empty achievements or certifications section.",
    "Something new the backend says.",
  ]);
  assert.deepEqual(parsed.present, ["Professional summary", "Contact details"]);
  assert.deepEqual(parsed.missing, ["Achievements or certifications"]);
  assert.deepEqual(parsed.other, ["Something new the backend says."]);
});

test("diagnostics map to groups, unknown types fall into 'other'", () => {
  assert.equal(diagnosticGroup("missing_standard_section"), "missing");
  assert.equal(diagnosticGroup("unclear_project_structure"), "incomplete");
  assert.equal(diagnosticGroup("missing_jd_keywords"), "job");
  assert.equal(diagnosticGroup("unusual_characters"), "formatting");
  assert.equal(diagnosticGroup("brand_new_type"), "other");
});

test("scored-or-not follows the scorer, per mode, and never guesses", () => {
  assert.equal(diagnosticIsScored("missing_standard_section", "readiness"), true);
  assert.equal(diagnosticIsScored("lack_of_measurable_impact", "jd_match"), true);
  assert.equal(diagnosticIsScored("unclear_experience_structure", "readiness"), true);
  assert.equal(diagnosticIsScored("unclear_experience_structure", "jd_match"), false);
  assert.equal(diagnosticIsScored("missing_jd_keywords", "jd_match"), true);
  assert.equal(diagnosticIsScored("missing_contact_info", "readiness"), false);
  assert.equal(diagnosticIsScored("missing_jd_skills", "jd_match"), false);
  assert.equal(diagnosticIsScored("date_format_inconsistency", "readiness"), false);
  assert.equal(diagnosticIsScored("brand_new_type", "readiness"), null);
});

test("job-description diagnostics carry term lists, not resume quotes", () => {
  assert.equal(affectedTextIsResumeQuote("missing_jd_keywords"), false);
  assert.equal(affectedTextIsResumeQuote("missing_jd_skills"), false);
  assert.equal(affectedTextIsResumeQuote("duplicate_content"), true);
});

test("every suggestion the scorer can emit gets a reason; unknown ones get none", () => {
  const emitted = [
    "Add the missing resume sections noted above to improve completeness.",
    "Add clear descriptions of responsibilities and outcomes to each experience entry.",
    "Add project descriptions and the technologies used for each project.",
    "Quantify achievements with specific numbers, percentages, or metrics where possible.",
    "Consider addressing these job description terms if genuinely applicable: kafka, rust.",
  ];
  for (const suggestion of emitted) {
    assert.ok(suggestionReason(suggestion, "readiness"), suggestion);
    assert.ok(suggestionReason(suggestion, "jd_match"), suggestion);
  }
  assert.equal(suggestionReason("Something the scorer never says.", "readiness"), null);
  assert.equal(isNoGapsSuggestion("The resume is well-structured; no major gaps were identified."), true);
});

test("a missing or foreign resume is distinguished from a retryable failure", () => {
  assert.equal(atsErrorKind(apiError(404)), "not-found");
  assert.equal(atsErrorKind(apiError(403)), "not-found");
  assert.equal(atsErrorKind(apiError(502)), "retryable");
  assert.equal(atsErrorKind(apiError(0)), "retryable");
  assert.match(atsErrorMessage(apiError(404)), /couldn't find this resume/);
  assert.match(atsErrorMessage(apiError(502, "The AI service didn't respond in time.")), /couldn't be scored/);
  assert.equal(atsErrorMessage(apiError(413, "Job description exceeds the maximum length of 20000 characters.")), "Job description exceeds the maximum length of 20000 characters.");
});
