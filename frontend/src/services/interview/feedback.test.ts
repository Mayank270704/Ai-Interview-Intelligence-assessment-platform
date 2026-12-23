import assert from "node:assert/strict";
import { test } from "node:test";

import React from "react";
import ReactDOMServer from "react-dom/server";

import {
  MIN_HIGHLIGHT_WORDS,
  PLACEHOLDERS,
  quoteFromAnswer,
  type TurnWithFeedback,
  highlightAnswer,
  humanise,
  readTurnFeedback,
} from "./feedback.ts";

/* --- Fixtures shaped like the backend's stored JSON ---------------------------- */

const ANSWER =
  "I would put a cache in front of the read path, keyed by the request parameters. " +
  "Then I'd measure p95 latency before and after, and watch the hit rate.";

function analysis(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    technical_correctness: "correct",
    demonstrated_concepts: ["Caching", "Latency measurement"],
    missing_concepts: ["Cache invalidation"],
    incorrect_concepts: [],
    reasoning_quality: "strong",
    answer_relevance: "high",
    technical_depth: "moderate",
    completeness: "partial",
    unsupported_claims: [],
    resume_claim_relationships: [],
    recommended_actions: ["probe_deeper", "SENTINEL_RECOMMENDED_ACTION"],
    concept_evidence: [
      { concept: "Caching", evidence: ["Proposes a cache keyed by request parameters."] },
      { concept: "Cache invalidation", evidence: ["Doesn't say how stale entries are removed."] },
    ],
    evidence: ["Plans to measure p95 latency before and after the change."],
    ...overrides,
  };
}

function evaluation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    technical_correctness: "strong",
    conceptual_understanding: "SENTINEL_CONCEPTUAL",
    completeness: "partial",
    technical_depth: "moderate",
    reasoning_quality: "strong",
    relevance: "high",
    application_ability: "SENTINEL_APPLICATION",
    confidence: "medium",
    evidence: ["Plans to measure p95 latency before and after the change."],
    gaps: ["Cache invalidation"],
    strengths: ["Caching", "Latency measurement"],
    unsupported_claims: [],
    uncertainty_notes: ["Evaluation is based only on the evidence provided in the current answer."],
    ...overrides,
  };
}

function turn(fields: { answer?: string | null; answer_analysis?: unknown; evaluation?: unknown } = {}): TurnWithFeedback {
  return {
    id: "t1",
    turn_number: 1,
    question: {
      question: "How would you speed up a slow endpoint?",
      target_concept: "Caching",
      difficulty: "medium",
      intent: "SENTINEL_INTENT",
      evaluation_focus: ["SENTINEL_EVALUATION_FOCUS"],
    },
    answer: ANSWER,
    created_at: "2026-12-05T10:00:00Z",
    answer_analysis: analysis(),
    evaluation: evaluation(),
    ...fields,
  } as TurnWithFeedback;
}

const values = (result: ReturnType<typeof readTurnFeedback>) =>
  Object.fromEntries((result.feedback?.judgements ?? []).map((j) => [j.key, j.value]));

/* --- Labels -------------------------------------------------------------------- */

test("every known analysis label reads in plain words", () => {
  const cases: [string, string, string, string][] = [
    ["technical_correctness", "technical_correctness", "correct", "Correct"],
    ["technical_correctness", "technical_correctness", "partially_correct", "Partly correct"],
    ["technical_correctness", "technical_correctness", "incorrect", "Incorrect"],
    ["technical_correctness", "technical_correctness", "unknown", "Couldn't be judged"],
    ["technical_depth", "technical_depth", "deep", "Deep"],
    ["technical_depth", "technical_depth", "moderate", "Moderate"],
    ["technical_depth", "technical_depth", "shallow", "Shallow"],
    ["technical_depth", "technical_depth", "insufficient", "Insufficient"],
    ["reasoning_quality", "reasoning_quality", "strong", "Strong"],
    ["reasoning_quality", "reasoning_quality", "adequate", "Adequate"],
    ["reasoning_quality", "reasoning_quality", "weak", "Weak"],
    ["reasoning_quality", "reasoning_quality", "unclear", "Unclear"],
    ["answer_relevance", "relevance", "high", "High"],
    ["answer_relevance", "relevance", "medium", "Medium"],
    ["answer_relevance", "relevance", "low", "Low"],
    ["answer_relevance", "relevance", "off_topic", "Off topic"],
    ["completeness", "completeness", "complete", "Complete"],
    ["completeness", "completeness", "partial", "Partial"],
    ["completeness", "completeness", "incomplete", "Incomplete"],
    ["completeness", "completeness", "vague", "Vague"],
  ];
  for (const [field, key, raw, expected] of cases) {
    const result = readTurnFeedback(turn({ answer_analysis: analysis({ [field]: raw }) }));
    const judgement = result.feedback?.judgements.find((j) => j.key === key);
    assert.equal(judgement?.value, expected, `${field}=${raw}`);
    assert.equal(judgement?.recognised, true, `${field}=${raw}`);
  }
});

test("labels are matched case-insensitively and trimmed", () => {
  const result = readTurnFeedback(turn({ answer_analysis: analysis({ technical_correctness: "  Partially_Correct " }) }));
  assert.equal(values(result).technical_correctness, "Partly correct");
});

test("correctness 'unknown' is shown as couldn't be judged, never as partial", () => {
  const result = readTurnFeedback(
    turn({ answer_analysis: analysis({ technical_correctness: "unknown" }), evaluation: evaluation({ technical_correctness: "partial" }) })
  );
  assert.equal(values(result).technical_correctness, "Couldn't be judged");
  assert.equal(
    result.feedback?.judgements.filter((j) => j.key === "technical_correctness").length,
    1,
    "exactly one correctness judgement, from the analysis"
  );
});

test("an unknown free-text label stays visible as given, marked unrecognised", () => {
  const result = readTurnFeedback(
    turn({ answer_analysis: analysis({ technical_depth: "very_deep-indeed", reasoning_quality: "Mostly sound" }) })
  );
  const depth = result.feedback?.judgements.find((j) => j.key === "technical_depth");
  assert.deepEqual(depth && { value: depth.value, recognised: depth.recognised }, { value: "Very deep indeed", recognised: false });
  assert.equal(values(result).reasoning_quality, "Mostly sound");
  assert.equal(humanise("off_topic"), "Off topic");
});

test("judgements come from the analysis, in a fixed order, with the evidence weight from the evaluation", () => {
  const result = readTurnFeedback(turn());
  assert.equal(result.feedback?.source, "analysis");
  assert.deepEqual(
    result.feedback?.judgements.map((j) => [j.label, j.value]),
    [
      ["Technical correctness", "Correct"],
      ["Depth", "Moderate"],
      ["Reasoning", "Strong"],
      ["Relevance to the question", "High"],
      ["Completeness", "Partial"],
    ]
  );
  assert.deepEqual(result.feedback?.evidenceWeight, { value: "Medium", recognised: true });
});

test("evidence weight: known values, an unknown value kept as text, absent without an evaluation", () => {
  for (const [raw, value, recognised] of [
    ["high", "High", true],
    ["low", "Low", true],
    ["very_high", "Very high", false],
  ] as const) {
    const result = readTurnFeedback(turn({ evaluation: evaluation({ confidence: raw }) }));
    assert.deepEqual(result.feedback?.evidenceWeight, { value, recognised });
  }
  assert.equal(readTurnFeedback(turn({ evaluation: null })).feedback?.evidenceWeight, null);
  assert.equal(readTurnFeedback(turn({ evaluation: evaluation({ confidence: 3 }) })).feedback?.evidenceWeight, null);
});

/* --- Sources and fallbacks ----------------------------------------------------- */

test("missing analysis: the evaluation is used and identified as the source", () => {
  const result = readTurnFeedback(
    turn({ answer_analysis: null, evaluation: evaluation({ technical_correctness: "partial", technical_depth: "limited" }) })
  );
  assert.equal(result.feedback?.source, "evaluation");
  assert.equal(values(result).technical_correctness, "Couldn't be judged");
  assert.equal(values(result).technical_depth, "Limited");
  assert.deepEqual(result.feedback?.evidenceWeight, { value: "Medium", recognised: true });
  assert.deepEqual(
    result.feedback?.demonstrated.map((c) => c.concept),
    ["Caching", "Latency measurement"]
  );
  assert.deepEqual(
    result.feedback?.missing.map((c) => c.concept),
    ["Cache invalidation"]
  );
  assert.deepEqual(result.feedback?.claims, []);
});

test("fallback correctness is read back through the evaluator's mapping; 'partial' means couldn't be judged", () => {
  // evaluator.py: correct -> strong, partially_correct -> moderate, incorrect -> weak, unknown/other -> partial.
  for (const [raw, expected, recognised] of [
    ["strong", "Correct", true],
    ["moderate", "Partly correct", true],
    ["weak", "Incorrect", true],
    ["partial", "Couldn't be judged", true],
    ["  Partial ", "Couldn't be judged", true],
    ["unknown", "Couldn't be judged", true],
    ["mostly_right", "Mostly right", false],
  ] as const) {
    const result = readTurnFeedback(turn({ answer_analysis: null, evaluation: evaluation({ technical_correctness: raw }) }));
    const judgement = result.feedback?.judgements.find((j) => j.key === "technical_correctness");
    assert.equal(result.feedback?.source, "evaluation", raw);
    assert.deepEqual(judgement && { value: judgement.value, recognised: judgement.recognised }, { value: expected, recognised }, raw);
  }
});

test("an analysis without any usable judgement counts as missing", () => {
  for (const broken of [{}, { technical_correctness: 5 }, { technical_correctness: "   " }]) {
    const result = readTurnFeedback(turn({ answer_analysis: broken }));
    assert.equal(result.feedback?.source, "evaluation", JSON.stringify(broken));
  }
});

test("missing evaluation: analysis feedback still shown, without an evidence weight", () => {
  const result = readTurnFeedback(turn({ evaluation: undefined }));
  assert.equal(result.feedback?.source, "analysis");
  assert.equal(result.feedback?.judgements.length, 5);
  assert.equal(result.feedback?.evidenceWeight, null);
});

test("neither analysis nor evaluation: no feedback, the answer still shown in full", () => {
  for (const [a, e] of [
    [null, null],
    [undefined, undefined],
    ["text", 42],
    [[], []],
  ]) {
    const result = readTurnFeedback(turn({ answer_analysis: a, evaluation: e }));
    assert.equal(result.feedback, null);
    assert.deepEqual(result.answer, [{ text: ANSWER, marked: false }]);
  }
});

test("malformed fields are dropped, not shown or thrown", () => {
  const result = readTurnFeedback(
    turn({
      answer_analysis: analysis({
        technical_depth: { nested: true },
        demonstrated_concepts: "Caching",
        missing_concepts: [null, 7, "  ", "Cache invalidation", { x: 1 }],
        concept_evidence: [null, "x", { concept: 3 }, { concept: "Caching", evidence: "not a list" }],
        evidence: [42, "Plans to measure p95 latency before and after the change."],
        resume_claim_relationships: [null, { relationship: "supports" }, { claim_text: "Led a team", relationship: 1 }],
      }),
    })
  );
  const feedback = result.feedback!;
  assert.equal(feedback.judgements.some((j) => j.key === "technical_depth"), false);
  assert.deepEqual(feedback.demonstrated, []);
  assert.deepEqual(
    feedback.missing.map((c) => c.concept),
    ["Cache invalidation"]
  );
  assert.deepEqual(feedback.claims, []);
  assert.equal(feedback.alsoDiscussed.length, 0);
});

test("a missing or non-string answer gives an empty answer, not a crash", () => {
  const result = readTurnFeedback(turn({ answer: null }));
  assert.deepEqual(result.answer, [{ text: "", marked: false }]);
});

/* --- What is never shown --------------------------------------------------------- */

test("placeholder sentences are removed from every list", () => {
  const placeholders = [...PLACEHOLDERS];
  const result = readTurnFeedback(
    turn({
      answer_analysis: null,
      evaluation: evaluation({ evidence: [placeholders[0]], gaps: [placeholders[1]], strengths: [placeholders[2]] }),
    })
  );
  const serialised = JSON.stringify(result);
  for (const sentence of placeholders) {
    assert.equal(serialised.includes(sentence), false, sentence);
  }
  assert.deepEqual(result.feedback?.notes, []);
  assert.deepEqual(result.feedback?.demonstrated, []);
  assert.deepEqual(result.feedback?.missing, []);
});

test("internal planning and derived duplicate fields never reach the display model", () => {
  const withDecision = { ...turn(), decision: { action: "probe_deeper", reasoning: "SENTINEL_DECISION" } };
  const serialised = JSON.stringify(readTurnFeedback(withDecision));
  for (const sentinel of [
    "SENTINEL_RECOMMENDED_ACTION",
    "probe_deeper",
    "SENTINEL_DECISION",
    "SENTINEL_INTENT",
    "SENTINEL_EVALUATION_FOCUS",
    "SENTINEL_CONCEPTUAL",
    "SENTINEL_APPLICATION",
    "Evaluation is based only on the evidence",
  ]) {
    assert.equal(serialised.includes(sentinel), false, sentinel);
  }
});

test("no numbers are invented: the model holds labels and text only", () => {
  const result = readTurnFeedback(turn());
  const numbers = JSON.stringify(result.feedback).match(/:\s*-?\d/g);
  assert.equal(numbers, null);
});

/* --- Concepts and notes ------------------------------------------------------------ */

test("concepts carry their own notes; notes for other concepts are kept separately", () => {
  const result = readTurnFeedback(
    turn({
      answer_analysis: analysis({
        concept_evidence: [
          { concept: "caching", evidence: ["Proposes a cache keyed by request parameters."] },
          { concept: "Load testing", evidence: ["Mentions measuring before and after."] },
          { concept: "Unused", evidence: [] },
        ],
      }),
    })
  );
  const feedback = result.feedback!;
  assert.deepEqual(feedback.demonstrated[0], {
    concept: "Caching",
    notes: ["Proposes a cache keyed by request parameters."],
  });
  assert.deepEqual(feedback.demonstrated[1], { concept: "Latency measurement", notes: [] });
  assert.deepEqual(feedback.alsoDiscussed, [{ concept: "Load testing", notes: ["Mentions measuring before and after."] }]);
});

test("repeated concepts and notes are listed once", () => {
  const result = readTurnFeedback(
    turn({ answer_analysis: analysis({ demonstrated_concepts: ["Caching", "caching", " Caching "], evidence: ["A note here.", "a note here."] }) })
  );
  assert.deepEqual(
    result.feedback?.demonstrated.map((c) => c.concept),
    ["Caching"]
  );
  assert.deepEqual(result.feedback?.notes, ["A note here."]);
});

test("unsupported claims are listed only when present", () => {
  assert.deepEqual(readTurnFeedback(turn()).feedback?.unsupportedClaims, []);
  const result = readTurnFeedback(turn({ answer_analysis: analysis({ unsupported_claims: ["Says it scales to millions of users."] }) }));
  assert.deepEqual(result.feedback?.unsupportedClaims, ["Says it scales to millions of users."]);
});

/* --- Resume claims ---------------------------------------------------------------- */

test("resume claims: unrelated and incomplete entries are left out; known relationships get a tone", () => {
  const result = readTurnFeedback(
    turn({
      answer_analysis: analysis({
        resume_claim_relationships: [
          { claim_text: "Cut p95 latency by 75%", relationship: "supports", evidence: "Describes the same caching change." },
          { claim_text: "Led a team of five", relationship: "contradicts", evidence: null },
          { claim_text: "Built the search service", relationship: "Clarifies" },
          { claim_text: "Knows Kubernetes", relationship: "unrelated", evidence: "Not discussed." },
          { claim_text: "Wrote the API", relationship: "partly_supports" },
          { claim_text: "  ", relationship: "supports" },
          { claim_text: "No relationship" },
        ],
      }),
    })
  );
  assert.deepEqual(result.feedback?.claims, [
    { claim: "Cut p95 latency by 75%", relationship: "Supports the claim", tone: "supported", note: "Describes the same caching change.", quoted: false },
    { claim: "Led a team of five", relationship: "Contradicts the claim", tone: "unsupported", note: null, quoted: false },
    { claim: "Built the search service", relationship: "Clarifies the claim", tone: "neutral", note: null, quoted: false },
    { claim: "Wrote the API", relationship: "Partly supports", tone: "neutral", note: null, quoted: false },
  ]);
});

test("resume claims: a vague or off-topic answer's support or contradiction reads as not verified", () => {
  const links = [
    { claim_text: "Combined FAISS and BM25 search", relationship: "contradicts", evidence: "Gave a vague answer." },
    { claim_text: "Cut p95 latency by 75%", relationship: "supports", evidence: null },
    { claim_text: "Built the search service", relationship: "clarifies", evidence: null },
  ];
  const expected = [
    { claim: "Combined FAISS and BM25 search", relationship: "Not verified", tone: "neutral", note: "Gave a vague answer.", quoted: false },
    { claim: "Cut p95 latency by 75%", relationship: "Not verified", tone: "neutral", note: null, quoted: false },
    { claim: "Built the search service", relationship: "Clarifies the claim", tone: "neutral", note: null, quoted: false },
  ];
  for (const overrides of [{ completeness: "vague" }, { answer_relevance: "off_topic" }]) {
    const result = readTurnFeedback(turn({ answer_analysis: analysis({ ...overrides, resume_claim_relationships: links }) }));
    assert.deepEqual(result.feedback?.claims, expected);
  }
  // The backend's own label for such links.
  const stored = readTurnFeedback(
    turn({
      answer_analysis: analysis({
        resume_claim_relationships: [{ claim_text: "Combined FAISS and BM25 search", relationship: "not_verified" }],
      }),
    })
  );
  assert.deepEqual(stored.feedback?.claims, [
    { claim: "Combined FAISS and BM25 search", relationship: "Not verified", tone: "neutral", note: null, quoted: false },
  ]);
});

test("resume claims: a repeated claim and relationship is listed once, keeping the first note", () => {
  const result = readTurnFeedback(
    turn({
      answer_analysis: analysis({
        resume_claim_relationships: [
          { claim_text: "Cut p95 latency by 75%", relationship: "supports", evidence: "First note." },
          { claim_text: "Cut p95 latency by 75%", relationship: "supports", evidence: "Second note." },
          { claim_text: " cut p95 latency by 75% ", relationship: "Supports", evidence: "Third note." },
          { claim_text: "Cut p95 latency by 75%", relationship: "clarifies", evidence: "Different relationship." },
          { claim_text: "Wrote the API", relationship: "partly_supports" },
          { claim_text: "Wrote the API", relationship: "Partly supports" },
        ],
      }),
    })
  );
  assert.deepEqual(result.feedback?.claims, [
    { claim: "Cut p95 latency by 75%", relationship: "Supports the claim", tone: "supported", note: "First note.", quoted: false },
    { claim: "Cut p95 latency by 75%", relationship: "Clarifies the claim", tone: "neutral", note: "Different relationship.", quoted: false },
    { claim: "Wrote the API", relationship: "Partly supports", tone: "neutral", note: null, quoted: false },
  ]);
  // The rendered list key (claim|relationship) is therefore unique.
  const keys = result.feedback!.claims.map((c) => `${c.claim}|${c.relationship}`);
  assert.equal(new Set(keys).size, keys.length);
});

/* --- Verbatim highlighting -------------------------------------------------------- */

const joined = (segments: { text: string }[]) => segments.map((s) => s.text).join("");
const marked = (segments: { text: string; marked: boolean }[]) => segments.filter((s) => s.marked).map((s) => s.text);

test("an exact passage is highlighted; the segments rebuild the answer exactly", () => {
  const { segments } = highlightAnswer(ANSWER, ["keyed by the request parameters"]);
  assert.deepEqual(marked(segments), ["keyed by the request parameters"]);
  assert.equal(joined(segments), ANSWER);
});

test("matching ignores case, spacing and typographic quotes, and keeps the answer's own text", () => {
  const answer = "We  Measured   the P95\nlatency – it’s now 220 ms on the busiest route.";
  const { segments } = highlightAnswer(answer, ["we measured the p95 latency – it's now 220 ms"]);
  assert.deepEqual(marked(segments), ["We  Measured   the P95\nlatency – it’s now 220 ms"]);
  assert.equal(joined(segments), answer);
});

test("wrapping quotes and a closing full stop on the evidence are ignored", () => {
  const { segments } = highlightAnswer(ANSWER, ["“Then I'd measure p95 latency before and after.”"]);
  assert.deepEqual(marked(segments), ["Then I'd measure p95 latency before and after"]);
});

test("punctuation inside the passage must match exactly", () => {
  const answer = "First, we add a cache; then we measure the hit rate carefully.";
  assert.deepEqual(marked(highlightAnswer(answer, ["we add a cache; then we measure"]).segments), ["we add a cache; then we measure"]);
  assert.deepEqual(marked(highlightAnswer(answer, ["we add a cache, then we measure"]).segments), []);
});

test("paraphrases are not highlighted", () => {
  const { segments, matched } = highlightAnswer(ANSWER, ["Plans to measure p95 latency before and after the change."]);
  assert.deepEqual(marked(segments), []);
  assert.equal(matched.size, 0);
});

test(`short fragments (under ${MIN_HIGHLIGHT_WORDS} words or 20 characters) are never highlighted`, () => {
  for (const fragment of ["a cache", "the read path", "p95 latency", "hit rate."]) {
    assert.deepEqual(marked(highlightAnswer(ANSWER, [fragment]).segments), [], fragment);
  }
  // Long enough on both counts:
  assert.deepEqual(marked(highlightAnswer(ANSWER, ["in front of the read path"]).segments), ["in front of the read path"]);
});

test("a match must not start or end inside a word", () => {
  const answer = "We precached the results of every slow query overnight.";
  assert.deepEqual(marked(highlightAnswer(answer, ["cached the results of every"]).segments), []);
  assert.deepEqual(marked(highlightAnswer(answer, ["the results of every slow quer"]).segments), []);
});

test("overlapping matches never produce overlapping highlights", () => {
  const answer = "We put a cache in front of the read path to cut latency for users.";
  const { segments } = highlightAnswer(answer, [
    "a cache in front of the read path",
    "in front of the read path to cut latency",
    "put a cache in front of the read",
  ]);
  const ranges: [number, number][] = [];
  let cursor = 0;
  for (const segment of segments) {
    if (segment.marked) {
      ranges.push([cursor, cursor + segment.text.length]);
    }
    cursor += segment.text.length;
  }
  for (let i = 1; i < ranges.length; i += 1) {
    assert.ok(ranges[i][0] >= ranges[i - 1][1], "highlights overlap");
  }
  assert.deepEqual(marked(segments), ["put a cache in front of the read"]);
  assert.equal(joined(segments), answer);
});

test("a quote that only partly overlaps a kept highlight stays in the notes; one wholly inside it doesn't", () => {
  const answer = "We put a cache in front of the read path to cut latency for users.";
  const kept = "put a cache in front of the read";
  const partial = "in front of the read path to cut latency";
  const inside = "a cache in front of the";

  const direct = highlightAnswer(answer, [kept, partial, inside]);
  assert.deepEqual(marked(direct.segments), [kept]);
  assert.equal(direct.matched.has(kept), true);
  assert.equal(direct.matched.has(inside), true, "wholly covered by the kept highlight");
  assert.equal(direct.matched.has(partial), false, "'path to cut latency' isn't highlighted anywhere");

  const result = readTurnFeedback(turn({ answer, answer_analysis: analysis({ evidence: [kept, partial, inside], concept_evidence: [] }) }));
  assert.deepEqual(marked(result.answer), [kept]);
  assert.deepEqual(result.feedback?.notes, [partial]);
  // Nothing the analysis cited is lost: each piece is either highlighted in full or listed.
  const shown = marked(result.answer).join(" ").toLowerCase();
  for (const quote of [kept, partial, inside]) {
    assert.ok(shown.includes(quote.toLowerCase()) || result.feedback!.notes.includes(quote), quote);
  }
});

test("a quote spanning two kept highlights, with unhighlighted text between them, isn't counted as shown", () => {
  const answer = "First we profile the slow endpoint carefully, then we add caching to the read path.";
  const a = "we profile the slow endpoint carefully,";
  const b = "then we add caching to the read path";
  const result = highlightAnswer(answer, [a, b, "the slow endpoint carefully, then we add caching"]);
  // The third quote spans both kept highlights, but the space between them isn't highlighted.
  assert.deepEqual(marked(result.segments), ["we profile the slow endpoint carefully", "then we add caching to the read path"]);
  assert.equal(result.matched.has("the slow endpoint carefully, then we add caching"), false);
});

test("a repeated passage is highlighted each time it appears", () => {
  const answer = "Measure the hit rate first. Later, measure the hit rate first again.";
  assert.equal(marked(highlightAnswer(answer, ["measure the hit rate first"]).segments).length, 2);
});

test("readTurnFeedback highlights verbatim notes and keeps only paraphrases in the notes list", () => {
  const result = readTurnFeedback(
    turn({
      answer_analysis: analysis({
        evidence: ["keyed by the request parameters", "Plans to measure p95 latency before and after the change."],
      }),
    })
  );
  assert.equal(result.highlighted, 1);
  assert.deepEqual(marked(result.answer), ["keyed by the request parameters"]);
  assert.deepEqual(result.feedback?.notes, ["Plans to measure p95 latency before and after the change."]);
  assert.equal(joined(result.answer), ANSWER);
});

test("regular-expression characters in evidence are treated literally", () => {
  const answer = "Use (a+b)* caching [per user] and $HOME paths for the cache files.";
  assert.deepEqual(marked(highlightAnswer(answer, ["(a+b)* caching [per user] and $HOME"]).segments), [
    "(a+b)* caching [per user] and $HOME",
  ]);
  assert.deepEqual(marked(highlightAnswer(answer, [".* caching .* and .*"]).segments), []);
});

/* --- Quoted claim evidence -------------------------------------------------------- */

const CLAIM_ANSWER =
  "I built it in Streamlit, with one home page and five analysis pages. When a student posts a query " +
  "to the /ask endpoint I transform it with the same vectorizer, and below the threshold the query " +
  "is saved in a PostgreSQL table.";

function claimLinks(evidence: string, relationship = "supports") {
  return (
    readTurnFeedback(
      turn({
        answer: CLAIM_ANSWER,
        answer_analysis: analysis({
          resume_claim_relationships: [{ claim_text: "Built a multi-page dashboard", relationship, evidence }],
        }),
      })
    ).feedback?.claims ?? []
  );
}

test("claim evidence found in the answer is quoted in the answer's own words", () => {
  assert.deepEqual(claimLinks("the query is saved in a PostgreSQL table."), [
    {
      claim: "Built a multi-page dashboard",
      relationship: "Supports the claim",
      tone: "supported",
      note: "the query is saved in a PostgreSQL table",
      quoted: true,
    },
  ]);
  // Case, spacing, punctuation and quote-mark style don't matter.
  const [link] = claimLinks("\u201CI BUILT it in Streamlit with one   home page\u201D");
  assert.equal(link.quoted, true);
  assert.equal(link.note, "I built it in Streamlit, with one home page");
});

test("support keeps only the excerpts that really are in the answer", () => {
  const evidence = "I built it in Streamlit with one home page and five analysis pages... exploring the 15,886 job postings";
  const [link] = claimLinks(evidence);
  assert.equal(link.quoted, true);
  assert.equal(link.note, "I built it in Streamlit, with one home page and five analysis pages");
  // Every excerpt real: all of them are shown, joined by an ellipsis.
  const [both] = claimLinks("five analysis pages\u2026 saved in a PostgreSQL table");
  assert.equal(both.note, "five analysis pages \u2026 saved in a PostgreSQL table");
});

test("other claim notes are quoted only when all of them is in the answer", () => {
  const [partial] = claimLinks("five analysis pages... exploring the 15,886 job postings", "clarifies");
  assert.equal(partial.quoted, false);
  assert.equal(partial.note, "five analysis pages... exploring the 15,886 job postings");
  const [whole] = claimLinks("five analysis pages", "clarifies");
  assert.equal(whole.quoted, true);
});

test("claim evidence that isn't in the answer stays the interviewer's note, never a quotation", () => {
  for (const evidence of [
    "Candidate stated that unanswered queries are logged to PostgreSQL.",
    "exploring the 15,886 job postings",
    "saved in a PostgreSQL tab",
    "Streamlit",
  ]) {
    const [link] = claimLinks(evidence);
    assert.equal(link.quoted, false, evidence);
    assert.equal(link.note, evidence);
  }
});

test("quoteFromAnswer matches whole words only and reads literal dots as punctuation", () => {
  assert.deepEqual(quoteFromAnswer("We used caching heavily.", "used cach"), { excerpts: [], complete: false });
  assert.deepEqual(quoteFromAnswer("We used caching heavily.", "used caching"), { excerpts: ["used caching"], complete: true });
  assert.deepEqual(quoteFromAnswer("we used SELECT ... FOR UPDATE on the row", "SELECT ... FOR UPDATE on the row"), {
    excerpts: ["SELECT ... FOR UPDATE on the row"],
    complete: true,
  });
  assert.deepEqual(quoteFromAnswer("We used caching heavily.", "\u2026"), { excerpts: [], complete: false });
});

/* --- Safe rendering ------------------------------------------------------------- */

test("markup in an answer stays text: segments are plain strings and render escaped", () => {
  const answer = 'I would <script>alert("x")</script> escape output & use <b>bold</b> templates carefully.';
  const { segments } = highlightAnswer(answer, ['<script>alert("x")</script> escape output & use']);
  assert.deepEqual(marked(segments), ['<script>alert("x")</script> escape output & use']);
  assert.equal(joined(segments), answer);
  assert.ok(segments.every((s) => typeof s.text === "string"));
  // Rendered the way the transcript renders them: text nodes and <mark> elements only.
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      ...segments.map((s, i) => (s.marked ? React.createElement("mark", { key: i }, s.text) : s.text))
    )
  );
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<b>"), false);
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.startsWith("I would <mark>&lt;script&gt;"));
});
