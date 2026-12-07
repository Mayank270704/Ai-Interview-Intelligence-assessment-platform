// A relative import with the extension (rather than "@/services/api/client") so
// Node's test runner can load this module; the shared client is unchanged.
import { apiRequest } from "../api/client.ts";

/*
 * The signed-in user's interview history for the dashboard:
 * GET /interviews?limit=50 (backend: app/schemas/interview.py, InterviewListResponse).
 *
 * The response is checked strictly against that contract. Anything malformed
 * is rejected with HistoryFormatError -- never defaulted or repaired -- so the
 * dashboard shows an error instead of statistics or scores that weren't sent.
 * Only the contract's fields are copied into the result, so nothing else the
 * server might add (an answer, a narrative) can reach the page.
 */

/** The backend's maximum, so the latest assessment and the assessed count see as much history as possible. */
export const HISTORY_LIMIT = 50;
const MAX_LIMIT = 50;

export type KnownInterviewStatus = "created" | "in_progress" | "completed";
export type InterviewDifficulty = "easy" | "medium" | "hard";

export interface InterviewHistoryAssessment {
  overall_score: number;
  technical_knowledge: number;
  knowledge_depth: number;
  problem_solving: number;
  communication: number;
  /** Null when no resume claims were checked. */
  resume_claim_accuracy: number | null;
  turns_assessed: number;
  /** ISO 8601 with a zone (the backend sends UTC). */
  created_at: string;
}

export interface InterviewHistoryItem {
  id: string;
  objective: string;
  difficulty: InterviewDifficulty;
  /** A known status, or any other stored value exactly as the backend sent it. */
  status: KnownInterviewStatus | (string & {});
  created_at: string;
  resume_id: string | null;
  candidate_id: string;
  answered_count: number;
  /** The latest stored timestamp for the interview, not an answer or completion time. */
  last_activity_at: string;
  /** Present only if an assessment was already generated; never created here. */
  assessment: InterviewHistoryAssessment | null;
}

export interface InterviewHistoryCounts {
  /** Always created + in_progress + completed + other. */
  total: number;
  created: number;
  in_progress: number;
  completed: number;
  /** Interviews whose status is none of the known three. */
  other: number;
}

export interface InterviewHistory {
  /** Newest first, at most `limit`. */
  items: InterviewHistoryItem[];
  limit: number;
  /** Across all of the user's interviews, regardless of `limit`. */
  counts: InterviewHistoryCounts;
}

/** The response didn't match the contract. `path` names the field; the data itself is never repeated. */
export class HistoryFormatError extends Error {
  readonly path: string;

  constructor(path: string, problem: string) {
    super(`Malformed interview history at ${path}: ${problem}`);
    this.name = "HistoryFormatError";
    this.path = path;
  }
}

/* --- Field readers: each returns the value or throws; none supplies a default --- */

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HistoryFormatError(path, "is not an object");
  }
  return value as JsonObject;
}

function field(source: JsonObject, key: string, path: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(source, key)) {
    throw new HistoryFormatError(path, "is missing");
  }
  return source[key];
}

function text(value: unknown, path: string, { nonEmpty }: { nonEmpty: boolean }): string {
  if (typeof value !== "string") {
    throw new HistoryFormatError(path, "is not a string");
  }
  if (nonEmpty && value.length === 0) {
    throw new HistoryFormatError(path, "is empty");
  }
  return value;
}

function integer(value: unknown, path: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new HistoryFormatError(path, `is not a whole number from ${min} to ${max === Number.MAX_SAFE_INTEGER ? "any" : max}`);
  }
  return value;
}

const score = (value: unknown, path: string) => integer(value, path, 0, 100);
const count = (value: unknown, path: string) => integer(value, path, 0);

const DIFFICULTIES: readonly InterviewDifficulty[] = ["easy", "medium", "hard"];

function difficulty(value: unknown, path: string): InterviewDifficulty {
  if (typeof value !== "string" || !(DIFFICULTIES as readonly string[]).includes(value)) {
    throw new HistoryFormatError(path, "is not easy, medium or hard");
  }
  return value as InterviewDifficulty;
}

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** An ISO 8601 date-time with a zone, checked field by field (no rollover of impossible dates). */
function isoDateTime(value: unknown, path: string): string {
  const match = typeof value === "string" ? ISO_DATE_TIME.exec(value) : null;
  if (!match) {
    throw new HistoryFormatError(path, "is not an ISO 8601 date-time with a zone");
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const offsetHours = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinutes = match[9] === undefined ? 0 : Number(match[9]);
  const valid =
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetHours <= 14 &&
    offsetMinutes <= 59 &&
    Number.isFinite(Date.parse(value as string));
  if (!valid) {
    throw new HistoryFormatError(path, "is not a real date-time");
  }
  return value as string;
}

/* --- The contract ------------------------------------------------------------------ */

function parseAssessment(value: unknown, path: string): InterviewHistoryAssessment {
  const source = object(value, path);
  const claim = field(source, "resume_claim_accuracy", `${path}.resume_claim_accuracy`);
  return {
    overall_score: score(field(source, "overall_score", `${path}.overall_score`), `${path}.overall_score`),
    technical_knowledge: score(
      field(source, "technical_knowledge", `${path}.technical_knowledge`),
      `${path}.technical_knowledge`
    ),
    knowledge_depth: score(field(source, "knowledge_depth", `${path}.knowledge_depth`), `${path}.knowledge_depth`),
    problem_solving: score(field(source, "problem_solving", `${path}.problem_solving`), `${path}.problem_solving`),
    communication: score(field(source, "communication", `${path}.communication`), `${path}.communication`),
    resume_claim_accuracy: claim === null ? null : score(claim, `${path}.resume_claim_accuracy`),
    turns_assessed: count(field(source, "turns_assessed", `${path}.turns_assessed`), `${path}.turns_assessed`),
    created_at: isoDateTime(field(source, "created_at", `${path}.created_at`), `${path}.created_at`),
  };
}

function parseItem(value: unknown, path: string): InterviewHistoryItem {
  const source = object(value, path);
  const read = (key: string) => field(source, key, `${path}.${key}`);
  const id = text(read("id"), `${path}.id`, { nonEmpty: true });
  const objective = text(read("objective"), `${path}.objective`, { nonEmpty: false });
  const level = difficulty(read("difficulty"), `${path}.difficulty`);
  const status = text(read("status"), `${path}.status`, { nonEmpty: true });
  const createdAt = isoDateTime(read("created_at"), `${path}.created_at`);
  const resume = read("resume_id");
  const resumeId = resume === null ? null : text(resume, `${path}.resume_id`, { nonEmpty: true });
  const candidateId = text(read("candidate_id"), `${path}.candidate_id`, { nonEmpty: true });
  const answeredCount = count(read("answered_count"), `${path}.answered_count`);
  const lastActivityAt = isoDateTime(read("last_activity_at"), `${path}.last_activity_at`);
  const stored = read("assessment");
  return {
    id,
    objective,
    difficulty: level,
    status,
    created_at: createdAt,
    resume_id: resumeId,
    candidate_id: candidateId,
    answered_count: answeredCount,
    last_activity_at: lastActivityAt,
    assessment: stored === null ? null : parseAssessment(stored, `${path}.assessment`),
  };
}

function parseCounts(value: unknown): InterviewHistoryCounts {
  const source = object(value, "counts");
  const read = (key: string) => count(field(source, key, `counts.${key}`), `counts.${key}`);
  const counts: InterviewHistoryCounts = {
    total: read("total"),
    created: read("created"),
    in_progress: read("in_progress"),
    completed: read("completed"),
    other: read("other"),
  };
  if (counts.total !== counts.created + counts.in_progress + counts.completed + counts.other) {
    throw new HistoryFormatError("counts.total", "does not equal created + in_progress + completed + other");
  }
  return counts;
}

/** Checks an untrusted response body against the contract and returns only its fields. */
export function parseInterviewHistory(value: unknown): InterviewHistory {
  const source = object(value, "$");

  const rawItems = field(source, "items", "items");
  if (!Array.isArray(rawItems)) {
    throw new HistoryFormatError("items", "is not a list");
  }
  const seen = new Set<string>();
  const items = rawItems.map((raw, index) => {
    const parsed = parseItem(raw, `items[${index}]`);
    if (seen.has(parsed.id)) {
      throw new HistoryFormatError(`items[${index}].id`, "repeats an earlier interview's id");
    }
    seen.add(parsed.id);
    return parsed;
  });

  const limit = integer(field(source, "limit", "limit"), "limit", 1, MAX_LIMIT);
  if (items.length > limit) {
    throw new HistoryFormatError("items", "has more entries than the limit");
  }

  return { items, limit, counts: parseCounts(field(source, "counts", "counts")) };
}

/**
 * The signed-in user's most recent interviews (newest first) and their counts.
 * Errors from the API client (ApiError, including network failures and the
 * session expiring) pass through unchanged; a malformed body is a HistoryFormatError.
 */
export async function fetchInterviewHistory(): Promise<InterviewHistory> {
  const history = parseInterviewHistory(await apiRequest<unknown>(`/interviews?limit=${HISTORY_LIMIT}`));
  if (history.limit !== HISTORY_LIMIT) {
    throw new HistoryFormatError("limit", `is not the ${HISTORY_LIMIT} that was requested`);
  }
  return history;
}
