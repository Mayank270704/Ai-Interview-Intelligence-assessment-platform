import type { InterviewTurn } from "@/services/api/types";

/*
 * Per-answer feedback, read from what the backend stores with each turn.
 *
 * `answer_analysis` is the AI interviewer's own judgement of the answer.
 * `evaluation` is derived from it by fixed rules (for example an "unknown"
 * correctness becomes "partial"), plus a rule-based evidence weight and some
 * placeholder sentences. So the analysis is preferred, and the evaluation is
 * used only when the analysis is missing, and is then labelled as such.
 *
 * Both arrive as untyped JSON, so everything is validated here: anything
 * malformed is dropped rather than shown or allowed to crash the page. The
 * interviewer's planning fields (recommended_actions, the decision, the
 * question's intent and evaluation_focus) are never read.
 */

/** A turn as the API actually returns it: the shared type omits the stored analysis. */
export type TurnWithFeedback = InterviewTurn & {
  answer_analysis?: unknown;
  evaluation?: unknown;
};

export type FeedbackSource = "analysis" | "evaluation";

export type JudgementKey = "technical_correctness" | "technical_depth" | "reasoning_quality" | "relevance" | "completeness";

export interface Judgement {
  key: JudgementKey;
  /** What is being judged, e.g. "Technical correctness". */
  label: string;
  /** The judgement in plain words, e.g. "Partly correct". */
  value: string;
  /** False when the stored label isn't one we know: shown as given, never remapped. */
  recognised: boolean;
}

export interface ConceptNote {
  concept: string;
  /** The analysis's notes about this concept, as it wrote them: usually paraphrases, sometimes exact quotations. */
  notes: string[];
}

export type ClaimTone = "supported" | "unsupported" | "neutral";

export interface ClaimLink {
  claim: string;
  relationship: string;
  tone: ClaimTone;
  note: string | null;
  /**
   * True only when the note is found word for word in this answer, so it can be
   * shown as a quotation. Otherwise it is the interviewer's own wording.
   */
  quoted: boolean;
}

export interface AnswerFeedback {
  source: FeedbackSource;
  judgements: Judgement[];
  /** Rule-based (from how much evidence was cited); null when no evaluation was stored. */
  evidenceWeight: { value: string; recognised: boolean } | null;
  demonstrated: ConceptNote[];
  missing: ConceptNote[];
  incorrect: ConceptNote[];
  /** Concepts with notes that aren't in any of the three lists above. */
  alsoDiscussed: ConceptNote[];
  /**
   * The analysis's general notes, except those shown in full as highlights in
   * the answer. May still include paraphrases and short exact quotations.
   */
  notes: string[];
  unsupportedClaims: string[];
  claims: ClaimLink[];
}

export interface AnswerSegment {
  text: string;
  /** True for a passage the analysis cited word for word. */
  marked: boolean;
}

export interface TurnFeedback {
  /** Null when nothing usable was stored for this answer. */
  feedback: AnswerFeedback | null;
  /** The answer split for display; joined, the segments are exactly the answer. */
  answer: AnswerSegment[];
  /** How many passages are highlighted. */
  highlighted: number;
}

/* --- Validation ------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** The evaluator's stand-ins for empty lists: not feedback, so never shown. */
export const PLACEHOLDERS: ReadonlySet<string> = new Set([
  "No direct evidence was provided in the current answer.",
  "No explicit gaps were identified from the available evidence.",
  "No explicit strengths were identified from the available evidence.",
]);

/** Strings only, trimmed, without placeholders or repeats (compared case-insensitively). */
function textList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const entry = text(item);
    if (!entry || PLACEHOLDERS.has(entry)) {
      continue;
    }
    const key = entry.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(entry);
    }
  }
  return out;
}

/* --- Labels ----------------------------------------------------------------- */

/** "off_topic" -> "Off topic": an unknown label stays visible, as given. */
export function humanise(label: string): string {
  const spaced = label.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

type LabelMap = Record<string, string>;

interface JudgementSpec {
  key: JudgementKey;
  label: string;
  analysisField: string;
  analysisLabels: LabelMap;
  evaluationField: string;
  evaluationLabels: LabelMap;
}

const JUDGEMENTS: readonly JudgementSpec[] = [
  {
    key: "technical_correctness",
    label: "Technical correctness",
    analysisField: "technical_correctness",
    analysisLabels: {
      correct: "Correct",
      partially_correct: "Partly correct",
      incorrect: "Incorrect",
      unknown: "Couldn't be judged",
    },
    evaluationField: "technical_correctness",
    // Read back through the backend evaluator's mapping (evaluator.py):
    // correct -> strong, partially_correct -> moderate, incorrect -> weak, and
    // unknown (or any unrecognised analysis value) -> partial. So "partial"
    // means the correctness couldn't be judged, not that it was partly correct.
    evaluationLabels: {
      strong: "Correct",
      moderate: "Partly correct",
      weak: "Incorrect",
      partial: "Couldn't be judged",
      unknown: "Couldn't be judged",
    },
  },
  {
    key: "technical_depth",
    label: "Depth",
    analysisField: "technical_depth",
    analysisLabels: { deep: "Deep", moderate: "Moderate", shallow: "Shallow", insufficient: "Insufficient" },
    evaluationField: "technical_depth",
    evaluationLabels: { deep: "Deep", moderate: "Moderate", shallow: "Shallow", limited: "Limited" },
  },
  {
    key: "reasoning_quality",
    label: "Reasoning",
    analysisField: "reasoning_quality",
    analysisLabels: { strong: "Strong", adequate: "Adequate", weak: "Weak", unclear: "Unclear" },
    evaluationField: "reasoning_quality",
    evaluationLabels: { strong: "Strong", moderate: "Moderate", weak: "Weak", limited: "Limited" },
  },
  {
    key: "relevance",
    label: "Relevance to the question",
    analysisField: "answer_relevance",
    analysisLabels: { high: "High", medium: "Medium", low: "Low", off_topic: "Off topic" },
    evaluationField: "relevance",
    evaluationLabels: { high: "High", medium: "Medium", low: "Low", off_topic: "Off topic" },
  },
  {
    key: "completeness",
    label: "Completeness",
    analysisField: "completeness",
    analysisLabels: { complete: "Complete", partial: "Partial", incomplete: "Incomplete", vague: "Vague" },
    evaluationField: "completeness",
    evaluationLabels: { complete: "Complete", partial: "Partial", incomplete: "Incomplete", vague: "Vague" },
  },
];

const EVIDENCE_WEIGHT_LABELS: LabelMap = { high: "High", medium: "Medium", low: "Low" };

function describe(raw: string, labels: LabelMap): { value: string; recognised: boolean } {
  const known = labels[raw.toLowerCase()];
  return known ? { value: known, recognised: true } : { value: humanise(raw), recognised: false };
}

function judgementsFrom(record: Record<string, unknown>, source: FeedbackSource): Judgement[] {
  const out: Judgement[] = [];
  for (const spec of JUDGEMENTS) {
    const raw = text(record[source === "analysis" ? spec.analysisField : spec.evaluationField]);
    if (raw) {
      const labels = source === "analysis" ? spec.analysisLabels : spec.evaluationLabels;
      out.push({ key: spec.key, label: spec.label, ...describe(raw, labels) });
    }
  }
  return out;
}

/* --- Resume claims ---------------------------------------------------------- */

const CLAIM_RELATIONSHIPS: Record<string, { label: string; tone: ClaimTone }> = {
  supports: { label: "Supports the claim", tone: "supported" },
  contradicts: { label: "Contradicts the claim", tone: "unsupported" },
  clarifies: { label: "Clarifies the claim", tone: "neutral" },
  not_verified: { label: "Not verified", tone: "neutral" },
};

/**
 * A vague or off-topic answer can't support or contradict a claim; the backend
 * records such a link as not verified (knowledge_intelligence/claims.py). The
 * same rule is applied here so answers stored before that rule read the same way.
 */
function isInconclusive(analysis: Record<string, unknown>): boolean {
  return (
    text(analysis.completeness)?.toLowerCase() === "vague" ||
    text(analysis.answer_relevance)?.toLowerCase() === "off_topic"
  );
}

/**
 * Claims the answer bears on. "Unrelated" ones and entries without a claim are
 * left out, and a repeated claim with the same relationship is listed once
 * (the first occurrence, with its own note).
 */
function claimsFrom(value: unknown, answer: string, inconclusive = false): ClaimLink[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: ClaimLink[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const claim = text(item.claim_text);
    const relationship = text(item.relationship);
    if (!claim || !relationship || relationship.toLowerCase() === "unrelated") {
      continue;
    }
    const kind = relationship.toLowerCase();
    const decisive = kind === "supports" || kind === "contradicts";
    const known = CLAIM_RELATIONSHIPS[inconclusive && decisive ? "not_verified" : kind];
    const label = known ? known.label : humanise(relationship);
    const key = `${claim.toLowerCase()}|${label.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    // A quotation shows only what the answer really says. Support keeps its real
    // excerpts (the backend scores it on them); any other note is quoted only when
    // all of it is in the answer, and otherwise stays the interviewer's own words.
    const evidence = text(item.evidence);
    const quote = evidence ? quoteFromAnswer(answer, evidence) : null;
    const quoted = quote !== null && quote.excerpts.length > 0 && (quote.complete || kind === "supports");
    out.push({
      claim,
      relationship: label,
      tone: known ? known.tone : "neutral",
      note: quoted ? quote.excerpts.join(" \u2026 ") : evidence,
      quoted,
    });
  }
  return out;
}

/* --- Concepts --------------------------------------------------------------- */

function conceptNotesFrom(value: unknown): Map<string, ConceptNote> {
  const byName = new Map<string, ConceptNote>();
  if (!Array.isArray(value)) {
    return byName;
  }
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const concept = text(item.concept);
    if (!concept) {
      continue;
    }
    const key = concept.toLowerCase();
    const existing = byName.get(key);
    const notes = textList(item.evidence);
    if (existing) {
      existing.notes = textList([...existing.notes, ...notes]);
    } else {
      byName.set(key, { concept, notes });
    }
  }
  return byName;
}

function withNotes(names: string[], notes: Map<string, ConceptNote>, used: Set<string>): ConceptNote[] {
  return names.map((concept) => {
    const key = concept.toLowerCase();
    used.add(key);
    return { concept, notes: notes.get(key)?.notes ?? [] };
  });
}

/* --- Highlighting ------------------------------------------------------------ */

/** Shortest passage worth highlighting: anything shorter could match by chance. */
export const MIN_HIGHLIGHT_WORDS = 4;
export const MIN_HIGHLIGHT_CHARS = 20;

const QUOTE_CHARS: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
};

/**
 * Case-folded text with typographic quotes straightened and whitespace runs
 * collapsed, plus the index in the original string of every character kept.
 */
function fold(source: string): { folded: string; origin: number[] } {
  let folded = "";
  const origin: number[] = [];
  let inSpace = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      if (!inSpace && folded.length > 0) {
        folded += " ";
        origin.push(i);
      }
      inSpace = true;
      continue;
    }
    inSpace = false;
    const straight = QUOTE_CHARS[ch] ?? ch;
    const lower = straight.toLowerCase();
    // Keep the index map one-to-one: a character whose lower case is longer stays as is.
    folded += lower.length === 1 ? lower : straight;
    origin.push(i);
  }
  if (folded.endsWith(" ")) {
    folded = folded.slice(0, -1);
    origin.pop();
  }
  return { folded, origin };
}

/** The evidence as it would appear in the answer: no wrapping quotes or closing full stop. */
function needleFor(evidence: string): string | null {
  const stripped = fold(evidence)
    .folded.replace(/^["'\s]+|["'\s]+$/g, "")
    .replace(/[.,;:!?]+$/, "")
    .replace(/["'\s]+$/, "");
  const words = stripped.split(" ").filter(Boolean).length;
  return stripped.length >= MIN_HIGHLIGHT_CHARS && words >= MIN_HIGHLIGHT_WORDS ? stripped : null;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

const QUOTE_WORD = /[\p{L}\p{N}]+/gu;
const ELLIPSIS = /\s*(?:\u2026|\.{3})\s*/;
/** Fewest words an excerpt needs to count as a quotation: one word matches by chance. */
export const MIN_QUOTE_WORDS = 2;

interface Word {
  word: string;
  start: number;
  end: number;
}

function wordsOf(source: string): Word[] {
  return [...source.matchAll(QUOTE_WORD)].map((match) => ({
    word: match[0].toLocaleLowerCase(),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

/**
 * The answer's own text for an excerpt found in it word for word, ignoring case,
 * spacing, punctuation and quote marks; null when it isn't there.
 */
function findInAnswer(excerpt: string, answer: string, answerWords: Word[]): string | null {
  const wanted = wordsOf(excerpt).map((w) => w.word);
  if (wanted.length < MIN_QUOTE_WORDS) {
    return null;
  }
  for (let start = 0; start + wanted.length <= answerWords.length; start += 1) {
    if (wanted.every((word, i) => answerWords[start + i].word === word)) {
      return answer.slice(answerWords[start].start, answerWords[start + wanted.length - 1].end);
    }
  }
  return null;
}

/**
 * The parts of a claim's evidence that really are in the answer, in the answer's
 * own words (the same check the backend scores with). The evidence is read as one
 * passage, or as excerpts joined by an ellipsis; complete is true when every excerpt
 * was found.
 */
export function quoteFromAnswer(answer: string, evidence: string): { excerpts: string[]; complete: boolean } {
  const answerWords = wordsOf(answer);
  const whole = findInAnswer(evidence, answer, answerWords);
  if (whole !== null) {
    return { excerpts: [whole], complete: true };
  }
  const pieces = evidence.split(ELLIPSIS).filter((piece) => wordsOf(piece).length > 0);
  const found = pieces.map((piece) => findInAnswer(piece, answer, answerWords));
  const excerpts = found.filter((piece): piece is string => piece !== null);
  return { excerpts, complete: excerpts.length > 0 && excerpts.length === pieces.length };
}

/**
 * Splits the answer into plain and highlighted segments. Only evidence found
 * word for word in the answer (ignoring case, spacing and typographic quotes,
 * and never starting or ending inside a word) is marked; overlapping matches
 * are dropped, the earliest and then longest kept. Plain strings only: the
 * caller renders them as text, so nothing in an answer is ever treated as HTML.
 */
export function highlightAnswer(answer: string, evidence: readonly string[]): {
  segments: AnswerSegment[];
  matched: Set<string>;
} {
  const { folded, origin } = fold(answer);
  const ranges: { start: number; end: number; evidence: string }[] = [];
  for (const item of evidence) {
    const needle = needleFor(item);
    if (!needle) {
      continue;
    }
    let from = 0;
    for (;;) {
      const at = folded.indexOf(needle, from);
      if (at < 0) {
        break;
      }
      const end = at + needle.length;
      const before = at > 0 ? folded[at - 1] : "";
      const after = end < folded.length ? folded[end] : "";
      if (!WORD_CHAR.test(before) && !WORD_CHAR.test(after)) {
        ranges.push({ start: at, end, evidence: item });
      }
      from = at + 1;
    }
  }

  ranges.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const kept: typeof ranges = [];
  for (const range of ranges) {
    const last = kept[kept.length - 1];
    if (!last || range.start >= last.end) {
      kept.push(range);
    }
  }

  // Evidence counts as shown only when one of its occurrences is wholly covered
  // by the highlights actually kept. A match dropped for overlapping another
  // may have words that aren't highlighted anywhere, so its note stays listed.
  const covered = (start: number, end: number) => {
    let reached = start;
    for (const range of kept) {
      if (range.end <= reached) {
        continue;
      }
      if (range.start > reached) {
        return false;
      }
      reached = range.end;
      if (reached >= end) {
        return true;
      }
    }
    return false;
  };
  const matched = new Set(ranges.filter((range) => covered(range.start, range.end)).map((range) => range.evidence));
  const segments: AnswerSegment[] = [];
  let cursor = 0;
  for (const range of kept) {
    const start = origin[range.start];
    const end = origin[range.end - 1] + 1;
    if (start > cursor) {
      segments.push({ text: answer.slice(cursor, start), marked: false });
    }
    segments.push({ text: answer.slice(start, end), marked: true });
    cursor = end;
  }
  if (cursor < answer.length || segments.length === 0) {
    segments.push({ text: answer.slice(cursor), marked: false });
  }
  return { segments, matched };
}

/* --- Putting it together ----------------------------------------------------- */

function usableAnalysis(value: unknown): Record<string, unknown> | null {
  return isRecord(value) && judgementsFrom(value, "analysis").length > 0 ? value : null;
}

function usableEvaluation(value: unknown): Record<string, unknown> | null {
  return isRecord(value) && judgementsFrom(value, "evaluation").length > 0 ? value : null;
}

/** Everything shown for one answered turn. */
export function readTurnFeedback(turn: TurnWithFeedback): TurnFeedback {
  const answerText = typeof turn.answer === "string" ? turn.answer : "";
  const analysis = usableAnalysis(turn.answer_analysis);
  const evaluation = usableEvaluation(turn.evaluation);

  if (!analysis && !evaluation) {
    return { feedback: null, answer: [{ text: answerText, marked: false }], highlighted: 0 };
  }

  const source: FeedbackSource = analysis ? "analysis" : "evaluation";
  const record = (analysis ?? evaluation) as Record<string, unknown>;

  const weightRaw = evaluation ? text(evaluation.confidence) : null;
  const evidenceWeight = weightRaw ? describe(weightRaw, EVIDENCE_WEIGHT_LABELS) : null;

  let demonstrated: ConceptNote[];
  let missing: ConceptNote[];
  let incorrect: ConceptNote[];
  let alsoDiscussed: ConceptNote[];
  let generalEvidence: string[];
  let unsupportedClaims: string[];
  let claims: ClaimLink[];

  if (analysis) {
    const conceptNotes = conceptNotesFrom(analysis.concept_evidence);
    const used = new Set<string>();
    demonstrated = withNotes(textList(analysis.demonstrated_concepts), conceptNotes, used);
    missing = withNotes(textList(analysis.missing_concepts), conceptNotes, used);
    incorrect = withNotes(textList(analysis.incorrect_concepts), conceptNotes, used);
    alsoDiscussed = [...conceptNotes.entries()]
      .filter(([key, entry]) => !used.has(key) && entry.notes.length > 0)
      .map(([, entry]) => entry);
    generalEvidence = textList(analysis.evidence);
    unsupportedClaims = textList(analysis.unsupported_claims);
    claims = claimsFrom(analysis.resume_claim_relationships, answerText, isInconclusive(analysis));
  } else {
    // Fallback: the evaluation's strengths and gaps are the analysis's concept
    // lists (placeholders already removed); it has no concept notes or claims.
    const none = new Map<string, ConceptNote>();
    const used = new Set<string>();
    demonstrated = withNotes(textList(record.strengths), none, used);
    missing = withNotes(textList(record.gaps), none, used);
    incorrect = [];
    alsoDiscussed = [];
    generalEvidence = textList(record.evidence);
    unsupportedClaims = textList(record.unsupported_claims);
    claims = [];
  }

  const conceptEvidence = [...demonstrated, ...missing, ...incorrect, ...alsoDiscussed].flatMap((c) => c.notes);
  const { segments, matched } = highlightAnswer(answerText, [...generalEvidence, ...conceptEvidence]);

  return {
    feedback: {
      source,
      judgements: judgementsFrom(record, source),
      evidenceWeight,
      demonstrated,
      missing,
      incorrect,
      alsoDiscussed,
      notes: generalEvidence.filter((note) => !matched.has(note)),
      unsupportedClaims,
      claims,
    },
    answer: segments,
    highlighted: segments.filter((segment) => segment.marked).length,
  };
}
