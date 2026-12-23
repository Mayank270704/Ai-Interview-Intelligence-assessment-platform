/**
 * Interview setup: the choices, how they're described, and the checks around
 * starting. Descriptions are written from the backend's actual behaviour:
 *
 * - Difficulty is the starting level. After each answer the interview can move
 *   one level up or down (backend turn_service._select_difficulty), except that
 *   with 0-2 years of work on the resume it never climbs above Medium unless the
 *   candidate chose Hard (question_engine/experience.py). The form suggests a
 *   starting level from those years (GET /resumes suggested_difficulty); harder means
 *   more complex applications, trade-offs and architecture, easier means more
 *   fundamental (question_engine/generator.py).
 * - Voice: questions can be read aloud (speech synthesis) and spoken answers are
 *   transcribed. Without synthesis on the server, the interview continues as text.
 * - Video: only the speech in a recording is transcribed and assessed; no
 *   visual, behavioural or emotion signal is computed (interviews.py).
 */

import type { CandidateProfile, QuestionDifficulty } from "@/services/api/types";

export type InterviewFormat = "text" | "voice" | "video";

export const DEFAULT_DIFFICULTY: QuestionDifficulty = "medium";
export const DEFAULT_FORMAT: InterviewFormat = "text";

export const DIFFICULTIES: readonly { value: QuestionDifficulty; label: string; description: string }[] = [
  { value: "easy", label: "Easy", description: "Starts with the fundamentals of each topic." },
  { value: "medium", label: "Medium", description: "Starts at a typical interview level. The usual choice." },
  {
    value: "hard",
    label: "Hard",
    description: "Starts with complex applications, trade-offs and system design.",
  },
];

export const FORMATS: readonly {
  value: InterviewFormat;
  label: string;
  icon: "keyboard" | "mic" | "video";
  description: string;
  needs: string;
}[] = [
  {
    value: "text",
    label: "Text",
    icon: "keyboard",
    description: "Read each question and type your answer.",
    needs: "Nothing extra needed.",
  },
  {
    value: "voice",
    label: "Voice",
    icon: "mic",
    description: "The interviewer can read questions aloud. You answer by speaking, and see what was transcribed.",
    needs: "Needs a microphone.",
  },
  {
    value: "video",
    label: "Video",
    icon: "video",
    description: "Answer on camera. Only your speech is transcribed and assessed; the video image isn't analysed.",
    needs: "Needs a camera and microphone.",
  },
];

export function difficultyLabel(value: QuestionDifficulty): string {
  return DIFFICULTIES.find((option) => option.value === value)?.label ?? value;
}

function yearsText(years: number): string {
  const rounded = Math.round(years * 10) / 10;
  if (rounded === 0) {
    return "no work experience";
  }
  return `about ${rounded} ${rounded === 1 ? "year" : "years"} of work`;
}

/** Why the form preselected a difficulty; null when the resume gave no usable dates. */
export function difficultySuggestionNote(
  years: number | null | undefined,
  suggested: QuestionDifficulty | null | undefined,
): string | null {
  if (years === null || years === undefined || !suggested) {
    return null;
  }
  const band = years <= 2 ? "0–2 years" : years <= 5 ? "2–5 years" : "over 5 years";
  return `Suggested ${difficultyLabel(suggested)}: your resume lists ${yearsText(years)} (${band}).`;
}

/** The junior ceiling, said up front so a capped level never comes as a surprise. */
export function difficultyCeilingNote(
  years: number | null | undefined,
  chosen: QuestionDifficulty,
): string | null {
  if (years === null || years === undefined || years > 2 || chosen === "hard") {
    return null;
  }
  return "With 0–2 years of experience, the interview stays at Medium or below. To go higher, choose Hard.";
}

export function formatLabel(value: InterviewFormat): string {
  return FORMATS.find((option) => option.value === value)?.label ?? value;
}

/** The backend requires a non-blank objective (NonBlankText: stripped, min 1). */
/** The server refuses longer objectives (backend app/core/input_limits.py). */
export const MAX_OBJECTIVE_CHARS = 300;

export function validateObjective(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return "Enter the role or topic this interview should focus on.";
  }
  if (trimmed.length > MAX_OBJECTIVE_CHARS) {
    return `Keep the role or topic to ${MAX_OBJECTIVE_CHARS} characters or fewer.`;
  }
  return null;
}

/** Exactly the address the setup page has always navigated to. */
export function interviewRoomHref(format: InterviewFormat, interviewId: string): string {
  return `/interview/${format}?interviewId=${interviewId}`;
}

/**
 * Up to three job titles from the extracted resume, for one-tap objectives.
 * Only real extracted data: nothing is suggested when there is no profile.
 */
export function objectiveSuggestions(profile: CandidateProfile | null | undefined, limit = 3): string[] {
  if (!profile) {
    return [];
  }
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const entry of profile.experience) {
    const title = entry.position?.trim();
    if (title && !seen.has(title.toLowerCase())) {
      seen.add(title.toLowerCase());
      titles.push(title);
    }
    if (titles.length === limit) {
      break;
    }
  }
  return titles;
}

/* --- Recording capability ------------------------------------------------- */

/**
 * The same test useMediaRecorder applies when recording starts (a supported
 * MediaRecorder MIME type and navigator.mediaDevices), run earlier so an
 * unusable format can be explained up front. The candidate lists are copied
 * from that hook, which is deliberately left unmodified; keep them in step.
 * No permission is requested here.
 */
const AUDIO_MIME_CANDIDATES = ["audio/webm", "audio/ogg", "audio/mp4"];
const VIDEO_MIME_CANDIDATES = ["video/webm", "video/mp4"];

export interface RecordingEnvironment {
  hasMediaRecorder: boolean;
  hasMediaDevices: boolean;
  isTypeSupported: (mimeType: string) => boolean;
}

export function recordingSupport(env: RecordingEnvironment): Record<InterviewFormat, boolean> {
  const can = (candidates: string[]) =>
    env.hasMediaRecorder && env.hasMediaDevices && candidates.some((type) => env.isTypeSupported(type));
  return { text: true, voice: can(AUDIO_MIME_CANDIDATES), video: can(VIDEO_MIME_CANDIDATES) };
}

export function browserRecordingEnvironment(): RecordingEnvironment {
  const hasMediaRecorder = typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined";
  return {
    hasMediaRecorder,
    hasMediaDevices: typeof navigator !== "undefined" && Boolean(navigator.mediaDevices),
    isTypeSupported: (type) => (hasMediaRecorder ? MediaRecorder.isTypeSupported(type) : false),
  };
}

/* --- Errors ---------------------------------------------------------------- */

export type StartErrorKind = "resume" | "objective" | "retryable";

function statusOf(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    return error.status;
  }
  return null;
}

export function startErrorKind(error: unknown): StartErrorKind {
  const status = statusOf(error);
  if (status === 404 || status === 403 || status === 400) {
    return "resume";
  }
  return status === 422 ? "objective" : "retryable";
}

export function startErrorMessage(error: unknown): string {
  switch (statusOf(error)) {
    case 404:
    case 403:
      return "This resume isn't available in your account. Upload your resume again to start an interview.";
    case 400:
      return "This resume can't be used to start an interview. Upload your resume again.";
    case 422:
      return "The interview settings weren't accepted. Check the role or topic, then try again.";
    case 502:
      return "The first question couldn't be generated right now. Your choices are kept, so you can try again in a moment.";
    default:
      return error instanceof Error && error.message ? error.message : "The interview didn't start. Try again.";
  }
}
