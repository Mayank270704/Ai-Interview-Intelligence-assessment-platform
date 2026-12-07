// Relative imports with the extension (as in history.ts) so Node's test runner
// can load this module; the imported helpers are reused unchanged.
import type { StatusTone } from "@/components/ui/StatusTag";

import { analysisHref, setupHref } from "../../components/flow/interviewFlow.ts";
import { NEW_INTERVIEW_HREF } from "../../components/shell/routes.ts";
import { CLAIM_NOT_ASSESSED, DIMENSIONS, type DimensionKey, formatDate, plural } from "../interview/results.ts";
import type { InterviewDifficulty, InterviewHistory, InterviewHistoryItem } from "./history.ts";

/*
 * The dashboard's view model: a pure transformation of a validated history.
 *
 * - Statistics come only from the backend's counts. No average is ever made.
 * - Scores come only from assessments that already exist; none are inferred.
 * - Only the fields listed in the types below are copied, so nothing else that
 *   might be on the input (an answer, a transcript, a narrative) can reach the page.
 */

/** Recent interviews shown before "Show more". */
export const RECENT_INITIAL_COUNT = 6;

/** last_activity_at is the latest stored timestamp, not when an answer was given or the interview ended. */
export const LAST_ACTIVITY_LABEL = "Last activity";

const NO_ASSESSMENT_LABEL = "No assessment yet";
/** The upload page (the same address the interviewFlow resume step uses). */
const RESUME_UPLOAD_HREF = "/resume/upload";

export interface DashboardDate {
  /** As the backend sent it. */
  iso: string;
  /** Formatted for display; null only if the date couldn't be read. */
  text: string | null;
}

export type DashboardStatKey = "total" | "completed" | "in_progress" | "not_started" | "other" | "assessed";

export interface DashboardStat {
  key: DashboardStatKey;
  label: string;
  value: number;
}

export interface StatusPresentation {
  /** The stored status, unchanged. */
  value: string;
  label: string;
  tone: StatusTone;
  /** False for a status the dashboard doesn't recognise; it is then shown as given. */
  known: boolean;
}

export interface DifficultyPresentation {
  value: InterviewDifficulty;
  label: string;
}

export interface RecentInterviewRow {
  id: string;
  objective: string;
  difficulty: DifficultyPresentation;
  status: StatusPresentation;
  started: DashboardDate;
  lastActivity: { label: typeof LAST_ACTIVITY_LABEL; date: DashboardDate };
  answeredCount: number;
  answeredLabel: string;
  /** The stored overall score, or null when no assessment exists. */
  score: number | null;
  scoreLabel: string;
  reportHref: string;
}

export interface LatestAssessmentDimension {
  key: DimensionKey;
  label: string;
  value: number;
}

export interface LatestAssessmentView {
  interviewId: string;
  objective: string;
  assessedOn: DashboardDate;
  overall: number;
  /** Rubric order; resume claim accuracy only when it was assessed. */
  dimensions: LatestAssessmentDimension[];
  claimAccuracy: number | null;
  /** Why claim accuracy is missing, when it is. */
  claimNote: string | null;
  turnsAssessed: number;
  reportHref: string;
}

export interface ResumeAction {
  key: "practice" | "ats" | "upload";
  label: string;
  href: string;
}

/** The interview whose resume the actions use. */
export interface ResumeSource {
  interviewId: string;
  objective: string;
  started: DashboardDate;
}

export interface DashboardModel {
  /** No interviews at all. */
  isEmpty: boolean;
  /** Every interview was loaded (counts.total <= items.length), so "none" and "latest" hold for all of them. */
  historyComplete: boolean;
  stats: DashboardStat[];
  /** Selected by newest assessment time among the loaded interviews. */
  latestAssessment: LatestAssessmentView | null;
  /** What the latest assessment does or doesn't cover; null when it needs no qualifier. */
  latestAssessmentNote: string | null;
  recent: {
    initial: RecentInterviewRow[];
    /** The rest of the loaded interviews, for "Show more". */
    more: RecentInterviewRow[];
    loadedCount: number;
    totalCount: number;
    /** Set when more interviews exist than were loaded. */
    note: string | null;
  };
  /**
   * Only resumes used in interviews are visible (there is no resume list), so a
   * found resume is not necessarily the newest uploaded one, and "not found"
   * never means the user has no resume.
   */
  resume: {
    hasResume: boolean;
    source: ResumeSource | null;
    /** Set when no resume was found and older interviews weren't loaded. */
    note: string | null;
    actions: ResumeAction[];
  };
  startInterviewHref: string;
}

/* --- Presentation ----------------------------------------------------------------- */

const KNOWN_STATUSES: Record<string, { label: string; tone: StatusTone }> = {
  completed: { label: "Completed", tone: "supported" },
  in_progress: { label: "In progress", tone: "info" },
  created: { label: "Not started", tone: "neutral" },
};

function statusOf(value: string): StatusPresentation {
  const known = KNOWN_STATUSES[value];
  return known
    ? { value, label: known.label, tone: known.tone, known: true }
    : { value, label: value, tone: "neutral", known: false };
}

const DIFFICULTY_LABELS: Record<InterviewDifficulty, string> = { easy: "Easy", medium: "Medium", hard: "Hard" };

function dateOf(iso: string): DashboardDate {
  return { iso, text: formatDate(iso) };
}

/** The results page for an interview, with the id encoded (same query parameter the page reads). */
export function reportHref(interviewId: string): string {
  return `/results?${new URLSearchParams({ interviewId }).toString()}`;
}

/* --- Sections --------------------------------------------------------------------- */

/** Every interview was loaded. The one condition behind Assessed, historyComplete and the notes. */
function isHistoryComplete({ counts, items }: InterviewHistory): boolean {
  return counts.total <= items.length;
}

function statsFrom(history: InterviewHistory): DashboardStat[] {
  const { counts, items } = history;
  const stats: DashboardStat[] = [
    { key: "total", label: "Total", value: counts.total },
    { key: "completed", label: "Completed", value: counts.completed },
    { key: "in_progress", label: "In progress", value: counts.in_progress },
  ];
  if (counts.created > 0) {
    stats.push({ key: "not_started", label: "Not started", value: counts.created });
  }
  if (counts.other > 0) {
    stats.push({ key: "other", label: "Other", value: counts.other });
  }
  // Counted from the loaded items, so only when they are all of the user's interviews.
  if (isHistoryComplete(history)) {
    stats.push({ key: "assessed", label: "Assessed", value: items.filter((entry) => entry.assessment).length });
  }
  return stats;
}

function rowFrom(entry: InterviewHistoryItem): RecentInterviewRow {
  const score = entry.assessment ? entry.assessment.overall_score : null;
  return {
    id: entry.id,
    objective: entry.objective,
    difficulty: { value: entry.difficulty, label: DIFFICULTY_LABELS[entry.difficulty] },
    status: statusOf(entry.status),
    started: dateOf(entry.created_at),
    lastActivity: { label: LAST_ACTIVITY_LABEL, date: dateOf(entry.last_activity_at) },
    answeredCount: entry.answered_count,
    answeredLabel: plural(entry.answered_count, "answer", "answers"),
    score,
    scoreLabel: score === null ? NO_ASSESSMENT_LABEL : `${score}/100`,
    reportHref: reportHref(entry.id),
  };
}

/** The interview whose stored assessment is newest; on a tie, the one listed first (more recent). */
function latestAssessmentFrom(items: InterviewHistoryItem[]): LatestAssessmentView | null {
  let latest: InterviewHistoryItem | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const entry of items) {
    if (!entry.assessment) {
      continue;
    }
    const time = Date.parse(entry.assessment.created_at);
    if (time > latestTime) {
      latest = entry;
      latestTime = time;
    }
  }
  if (!latest?.assessment) {
    return null;
  }

  const stored = latest.assessment;
  const dimensions: LatestAssessmentDimension[] = [];
  for (const dimension of DIMENSIONS) {
    const value = stored[dimension.key];
    if (value !== null) {
      dimensions.push({ key: dimension.key, label: dimension.label, value });
    }
  }
  return {
    interviewId: latest.id,
    objective: latest.objective,
    assessedOn: dateOf(stored.created_at),
    overall: stored.overall_score,
    dimensions,
    claimAccuracy: stored.resume_claim_accuracy,
    claimNote: stored.resume_claim_accuracy === null ? CLAIM_NOT_ASSESSED : null,
    turnsAssessed: stored.turns_assessed,
    reportHref: reportHref(latest.id),
  };
}

/** Says how far the latest assessment can be trusted to be the latest. */
function latestAssessmentNoteFor(found: boolean, complete: boolean, loaded: number): string | null {
  if (complete) {
    return found ? null : "No assessments yet.";
  }
  if (loaded === 0) {
    // Nothing was loaded, so nothing can be found or ruled out.
    return "No interviews were loaded, so no assessment can be shown.";
  }
  if (loaded === 1) {
    return found
      ? "Latest assessment is from your most recent interview. Older interviews aren't included."
      : "Your most recent interview has no assessment. Older interviews aren't included.";
  }
  return found
    ? `Latest among your ${loaded} most recent interviews. Older interviews aren't included.`
    : `None of your ${loaded} most recent interviews has an assessment. Older interviews aren't included.`;
}

/** Why no resume is offered when older interviews weren't loaded. */
function missingResumeNoteFor(loaded: number): string {
  if (loaded === 0) {
    return "No interviews were loaded, so no resume can be shown.";
  }
  if (loaded === 1) {
    return "Your most recent interview didn't use a resume. Older interviews aren't included.";
  }
  return `None of your ${loaded} most recent interviews used a resume. Older interviews aren't included.`;
}

/**
 * Actions for the resume of the most recently started interview that used one.
 *
 * The backend returns interviews ordered by created_at DESC, id DESC, so the
 * loaded items are the user's most recently started interviews and the first
 * match is the most recently started interview that used a resume -- across
 * the whole history, not just the loaded part. Only "none found" depends on
 * whether every interview was loaded.
 */
function resumeFrom(items: InterviewHistoryItem[], complete: boolean): DashboardModel["resume"] {
  const source = items.find((entry) => entry.resume_id !== null);
  if (!source?.resume_id) {
    return {
      hasResume: false,
      source: null,
      note: complete ? null : missingResumeNoteFor(items.length),
      actions: [{ key: "upload", label: "Upload a resume", href: RESUME_UPLOAD_HREF }],
    };
  }
  return {
    hasResume: true,
    source: { interviewId: source.id, objective: source.objective, started: dateOf(source.created_at) },
    note: null,
    actions: [
      {
        key: "practice",
        label: "Practice again with this resume",
        href: setupHref(source.resume_id, source.candidate_id),
      },
      { key: "ats", label: "Check ATS fit", href: analysisHref(source.resume_id) },
      { key: "upload", label: "Upload a new resume", href: RESUME_UPLOAD_HREF },
    ],
  };
}

/* --- The model -------------------------------------------------------------------- */

export function buildDashboard(history: InterviewHistory): DashboardModel {
  const { items, counts } = history;
  const rows = items.map(rowFrom);
  const complete = isHistoryComplete(history);
  const latestAssessment = latestAssessmentFrom(items);
  return {
    isEmpty: counts.total === 0,
    historyComplete: complete,
    stats: statsFrom(history),
    latestAssessment,
    latestAssessmentNote: latestAssessmentNoteFor(latestAssessment !== null, complete, items.length),
    recent: {
      initial: rows.slice(0, RECENT_INITIAL_COUNT),
      more: rows.slice(RECENT_INITIAL_COUNT),
      loadedCount: items.length,
      totalCount: counts.total,
      note:
        counts.total > items.length
          ? `Showing your ${items.length} most recent of ${counts.total} interviews.`
          : null,
    },
    resume: resumeFrom(items, complete),
    startInterviewHref: NEW_INTERVIEW_HREF,
  };
}
