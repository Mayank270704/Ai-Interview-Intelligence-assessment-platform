/**
 * Plain-language explanations of the ATS score, written from the backend's
 * actual implementation (backend app/ai/ats/scorer.py, diagnostics.py,
 * keywords.py). Nothing here computes or adjusts a score: the API's numbers are
 * shown as returned, and this module only says what they mean.
 *
 * The API returns one overall score; the five signal scores behind it are not
 * part of the response, so they are described here, never estimated.
 */

import type { ATSMode } from "@/services/api/types";

/** The backend rejects longer job descriptions (scorer._MAX_JD_TEXT_LENGTH). */
export const JOB_DESCRIPTION_MAX = 20_000;
/** The backend compares at most this many job-description terms (keywords._MAX_JD_TERMS). */
export const JD_TERM_LIMIT = 30;

export function validateJobDescription(text: string): string | null {
  const length = text.trim().length;
  if (length > JOB_DESCRIPTION_MAX) {
    return `The job description is ${length.toLocaleString("en")} characters. The limit is ${JOB_DESCRIPTION_MAX.toLocaleString("en")}; remove anything that isn't part of the role, such as benefits or company history.`;
  }
  return null;
}

/* --- Methodology ----------------------------------------------------------- */

export type FeedbackField = "section_feedback" | "experience_feedback" | "project_feedback" | "measurable_impact_feedback";

export interface Signal {
  key: string;
  label: string;
  /** How the backend measures it, in plain words. */
  rule: string;
  /** The response field holding this signal's feedback, if it has one. */
  feedback: FeedbackField | "keywords" | null;
}

const SECTIONS: Signal = {
  key: "sections",
  label: "Section completeness",
  rule: "Seven standard sections are checked: summary, skills, experience, education, projects, achievements or certifications, and contact details. Each one present counts equally.",
  feedback: "section_feedback",
};

const IMPACT: Signal = {
  key: "impact",
  label: "Measurable impact",
  rule: "Counts achievements stated with numbers, such as percentages or metrics. Three or more earns the full share.",
  feedback: "measurable_impact_feedback",
};

export const SIGNALS: Record<ATSMode, Signal[]> = {
  readiness: [
    SECTIONS,
    {
      key: "skills",
      label: "Skills listed",
      rule: "Counts the skills and technologies listed. Eight or more earns the full share.",
      feedback: null,
    },
    {
      key: "experience",
      label: "Experience structure",
      rule: "The share of experience entries with a company, position, start date and description.",
      feedback: "experience_feedback",
    },
    {
      key: "projects",
      label: "Project structure",
      rule: "The share of projects with both a description and the technologies used.",
      feedback: "project_feedback",
    },
    IMPACT,
  ],
  jd_match: [
    SECTIONS,
    {
      key: "keywords",
      label: "Keyword match",
      rule: `The share of the job description's key terms found anywhere in your resume. Up to ${JD_TERM_LIMIT} of its most frequent significant terms are compared.`,
      feedback: "keywords",
    },
    {
      key: "experience",
      label: "Experience relevance",
      rule: "The share of those terms that appear in your job titles and experience descriptions.",
      feedback: "experience_feedback",
    },
    {
      key: "projects",
      label: "Project relevance",
      rule: "The share of those terms that appear in your project names, descriptions and technologies.",
      feedback: "project_feedback",
    },
    IMPACT,
  ],
};

export const MODE_COPY: Record<ATSMode, { label: string; scoreLabel: string; summary: string }> = {
  readiness: {
    label: "Resume readiness",
    scoreLabel: "Resume readiness, scored without a job description",
    summary:
      "How complete and well-structured your resume is on its own. It doesn't say how well you fit any particular role.",
  },
  jd_match: {
    label: "Match with a job description",
    scoreLabel: "Match with the job description you pasted",
    summary: "How closely your resume's content overlaps with the job description you pasted.",
  },
};

/* --- Section feedback ------------------------------------------------------ */

/** Split the scorer's section lines ("Skills section present." / "Missing or empty skills section."). */
export function parseSectionFeedback(lines: readonly string[]): {
  present: string[];
  missing: string[];
  other: string[];
} {
  const present: string[] = [];
  const missing: string[] = [];
  const other: string[] = [];
  for (const line of lines) {
    const missingMatch = /^Missing or empty (.+) section\.$/.exec(line);
    const presentMatch = /^(.+) section present\.$/.exec(line);
    if (missingMatch) {
      missing.push(capitalize(missingMatch[1]));
    } else if (presentMatch) {
      present.push(capitalize(presentMatch[1]));
    } else {
      // Unrecognised wording is shown verbatim rather than dropped.
      other.push(line);
    }
  }
  return { present, missing, other };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/* --- Diagnostics ----------------------------------------------------------- */

export type DiagnosticGroup = "missing" | "incomplete" | "job" | "formatting" | "other";

export const DIAGNOSTIC_GROUPS: Record<DiagnosticGroup, { title: string; description: string }> = {
  missing: { title: "Missing information", description: "Sections or details the resume doesn't include." },
  incomplete: { title: "Incomplete entries", description: "Entries that are present but missing parts." },
  job: { title: "Gaps against the job description", description: "Terms from the job description your resume doesn't use." },
  formatting: {
    title: "Formatting and text",
    description: "Things that can confuse automated parsing or a reader. These don't change the score.",
  },
  other: { title: "Other findings", description: "Other findings from the analysis." },
};

const DIAGNOSTIC_GROUP_BY_TYPE: Record<string, DiagnosticGroup> = {
  missing_standard_section: "missing",
  missing_contact_info: "missing",
  unclear_experience_structure: "incomplete",
  unclear_project_structure: "incomplete",
  lack_of_measurable_impact: "incomplete",
  missing_jd_keywords: "job",
  missing_jd_skills: "job",
  date_format_inconsistency: "formatting",
  duplicate_content: "formatting",
  unusual_characters: "formatting",
  broken_bullet_or_extraction_signal: "formatting",
};

export function diagnosticGroup(type: string): DiagnosticGroup {
  return DIAGNOSTIC_GROUP_BY_TYPE[type] ?? "other";
}

/**
 * Whether a diagnostic describes the same condition a scored signal measures
 * in this mode. Derived from the scorer, not a severity judgement: the backend
 * defines no severity, so none is invented.
 *
 * - missing_contact_info is not scored: it fires when email OR phone is
 *   missing, but the score only counts contact details missing when both are.
 * - missing_jd_skills is not scored: keyword match searches the whole resume,
 *   not only the skills list.
 * - Experience and project structure are scored in readiness mode only.
 */
export function diagnosticIsScored(type: string, mode: ATSMode): boolean | null {
  switch (type) {
    case "missing_standard_section":
    case "lack_of_measurable_impact":
      return true;
    case "missing_jd_keywords":
      return mode === "jd_match";
    case "unclear_experience_structure":
    case "unclear_project_structure":
      return mode === "readiness";
    case "missing_contact_info":
    case "missing_jd_skills":
    case "date_format_inconsistency":
    case "duplicate_content":
    case "unusual_characters":
    case "broken_bullet_or_extraction_signal":
      return false;
    default:
      return null; // An unknown type: say nothing rather than guess.
  }
}

/** Only these types put resume text in affected_text; the JD types put term lists there. */
export function affectedTextIsResumeQuote(type: string): boolean {
  return type !== "missing_jd_keywords" && type !== "missing_jd_skills";
}

/* --- Suggestions ----------------------------------------------------------- */

/**
 * Why a backend suggestion matters, keyed by the wording the scorer emits
 * (scorer._suggestions). Unrecognised suggestions are shown without a reason
 * rather than given an invented one.
 */
export function suggestionReason(suggestion: string, mode: ATSMode): string | null {
  const share = "one of the five equally weighted parts of this score";
  if (suggestion.startsWith("Add the missing resume sections")) {
    return `Section completeness is ${share}; each of the seven standard sections counts the same.`;
  }
  if (suggestion.startsWith("Add clear descriptions of responsibilities")) {
    return mode === "readiness"
      ? `Experience structure is ${share}; an entry only counts when it has a company, position, start date and description.`
      : "Experience relevance looks for the job's terms in your job titles and descriptions, so an entry without a description can't match any.";
  }
  if (suggestion.startsWith("Add project descriptions")) {
    return mode === "readiness"
      ? `Project structure is ${share}; a project only counts when it has both a description and its technologies.`
      : "Project relevance looks for the job's terms in your project descriptions and technologies, so missing ones can't match.";
  }
  if (suggestion.startsWith("Quantify achievements")) {
    return `Measurable impact is ${share}; up to three achievements stated with numbers count toward it.`;
  }
  if (suggestion.startsWith("Consider addressing these job description terms")) {
    return `Keyword match is ${share}. Only add a term if it's true of your experience: the interview can ask you about it.`;
  }
  return null;
}

/** True for the scorer's "nothing to fix" message, which isn't an action. */
export function isNoGapsSuggestion(suggestion: string): boolean {
  return suggestion.startsWith("The resume is well-structured");
}

/* --- Errors ---------------------------------------------------------------- */

function statusOf(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    return error.status;
  }
  return null;
}

/** "not-found" means the resume can't be scored at all, so the page offers an upload instead. */
export function atsErrorKind(error: unknown): "not-found" | "retryable" {
  const status = statusOf(error);
  return status === 404 || status === 403 ? "not-found" : "retryable";
}

export function atsErrorMessage(error: unknown): string {
  switch (statusOf(error)) {
    case 404:
    case 403:
      return "We couldn't find this resume in your account. It may belong to another account, or the link may be incomplete.";
    case 422:
      return "The job description couldn't be processed. Check that it's plain text, then score again.";
    case 502:
      return "The resume couldn't be scored right now. Try again in a moment.";
    default:
      // 0 (network), 413 (server's length message) and 503 are already accurate.
      return error instanceof Error && error.message ? error.message : "Scoring didn't complete. Try again.";
  }
}
