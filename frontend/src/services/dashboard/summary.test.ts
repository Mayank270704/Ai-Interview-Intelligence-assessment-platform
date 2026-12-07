import assert from "node:assert/strict";
import { test } from "node:test";

import { analysisHref, setupHref } from "../../components/flow/interviewFlow.ts";
import { NEW_INTERVIEW_HREF } from "../../components/shell/routes.ts";
import { CLAIM_NOT_ASSESSED, DIMENSIONS, formatDate } from "../interview/results.ts";
import type { InterviewHistory, InterviewHistoryAssessment, InterviewHistoryItem } from "./history.ts";
import { LAST_ACTIVITY_LABEL, RECENT_INITIAL_COUNT, buildDashboard } from "./summary.ts";

/*
 * The dashboard's view model, built from a validated history. Statistics come
 * only from the backend's counts; scores only from stored assessments.
 */

function assessment(overrides: Partial<InterviewHistoryAssessment> = {}): InterviewHistoryAssessment {
  return {
    overall_score: 72,
    technical_knowledge: 77,
    knowledge_depth: 53,
    problem_solving: 75,
    communication: 86,
    resume_claim_accuracy: 75,
    turns_assessed: 4,
    created_at: "2026-12-05T12:30:00Z",
    ...overrides,
  };
}

let sequence = 0;
function item(overrides: Partial<InterviewHistoryItem> = {}): InterviewHistoryItem {
  sequence += 1;
  return {
    id: `interview-${sequence}`,
    objective: `Objective ${sequence}`,
    difficulty: "medium",
    status: "completed",
    created_at: "2026-12-05T12:00:00Z",
    resume_id: `resume-${sequence}`,
    candidate_id: `candidate-${sequence}`,
    answered_count: 3,
    last_activity_at: "2026-12-05T12:30:00Z",
    assessment: null,
    ...overrides,
  };
}

function history(items: InterviewHistoryItem[], counts?: Partial<InterviewHistory["counts"]>): InterviewHistory {
  const tally = { created: 0, in_progress: 0, completed: 0, other: 0 };
  for (const entry of items) {
    const known = ["created", "in_progress", "completed"] as const;
    const bucket = known.find((status) => status === entry.status) ?? "other";
    tally[bucket] += 1;
  }
  const merged = { ...tally, ...counts };
  return {
    items,
    limit: 50,
    counts: {
      total: counts?.total ?? merged.created + merged.in_progress + merged.completed + merged.other,
      ...merged,
    },
  };
}

const statsOf = (h: InterviewHistory) =>
  buildDashboard(h).stats.map((stat) => [stat.key, stat.label, stat.value] as const);

/* --- Statistics ----------------------------------------------------------------- */

test("statistics come only from the backend counts, in a fixed order", () => {
  // The loaded items say something different on purpose: counts win.
  const h = history([item(), item()], { total: 9, created: 0, in_progress: 1, completed: 8, other: 0 });

  assert.deepEqual(statsOf(h), [
    ["total", "Total", 9],
    ["completed", "Completed", 8],
    ["in_progress", "In progress", 1],
  ]);
});

test("Total, Completed and In progress always show, even at zero", () => {
  assert.deepEqual(statsOf(history([])), [
    ["total", "Total", 0],
    ["completed", "Completed", 0],
    ["in_progress", "In progress", 0],
    ["assessed", "Assessed", 0],
  ]);
});

test("Not started shows only when created > 0, Other only when other > 0", () => {
  const h = history(
    [item({ status: "created" }), item({ status: "archived" }), item({ status: "in_progress" }), item()],
    { total: 4, created: 1, in_progress: 1, completed: 1, other: 1 }
  );
  assert.deepEqual(statsOf(h), [
    ["total", "Total", 4],
    ["completed", "Completed", 1],
    ["in_progress", "In progress", 1],
    ["not_started", "Not started", 1],
    ["other", "Other", 1],
    ["assessed", "Assessed", 0],
  ]);
});

test("Assessed shows only when the loaded items cover every interview", () => {
  const items = [item({ assessment: assessment() }), item(), item({ assessment: assessment() })];

  // Loaded items cover everything (total == loaded): shown, counted from the items.
  const covered = buildDashboard(history(items)).stats.find((stat) => stat.key === "assessed");
  assert.deepEqual(covered, { key: "assessed", label: "Assessed", value: 2 });

  // More interviews exist than were loaded: the assessed count would be a guess, so it's left out.
  const partial = buildDashboard(history(items, { total: 60, completed: 60 }));
  assert.equal(partial.stats.some((stat) => stat.key === "assessed"), false);
});

test("no average score is calculated or shown anywhere", () => {
  const model = buildDashboard(
    history([item({ assessment: assessment({ overall_score: 41 }) }), item({ assessment: assessment({ overall_score: 90 }) })])
  );
  const serialised = JSON.stringify(model).toLowerCase();
  assert.equal(serialised.includes("average"), false);
  assert.equal(serialised.includes("mean"), false);
  assert.equal(serialised.includes("65.5"), false, "the mean of 41 and 90 must not appear");
});

/* --- Latest assessment ------------------------------------------------------------ */

test("the latest assessment is the one with the newest assessment time, not the newest interview", () => {
  const newestInterview = item({
    created_at: "2026-12-06T09:00:00Z",
    assessment: assessment({ created_at: "2026-12-06T09:40:00Z", overall_score: 55 }),
  });
  const assessedLater = item({
    created_at: "2026-12-01T09:00:00Z",
    // 16:30 at +05:30 is 11:00Z, later than 09:40Z: compared as instants, not as text.
    assessment: assessment({ created_at: "2026-12-06T16:30:00+05:30", overall_score: 81 }),
  });
  const model = buildDashboard(history([newestInterview, item(), assessedLater]));

  assert.equal(model.latestAssessment?.interviewId, assessedLater.id);
  assert.equal(model.latestAssessment?.overall, 81);
  // Every interview was loaded, so this is the latest overall: no qualifier.
  assert.equal(model.historyComplete, true);
  assert.equal(model.latestAssessmentNote, null);
});

test("assessments at the same moment: the more recent interview in the list wins", () => {
  const first = item({ assessment: assessment({ created_at: "2026-12-05T12:00:00Z" }) });
  const second = item({ assessment: assessment({ created_at: "2026-12-05T17:30:00+05:30" }) });
  assert.equal(buildDashboard(history([first, second])).latestAssessment?.interviewId, first.id);
});

test("no assessment anywhere: the latest assessment is null", () => {
  for (const model of [buildDashboard(history([item(), item({ status: "in_progress" })])), buildDashboard(history([]))]) {
    assert.equal(model.latestAssessment, null);
    assert.equal(model.latestAssessmentNote, "No assessments yet.");
  }
});

/* --- Coverage: what the loaded interviews can and can't say ----------------------- */

test("historyComplete is true only when every interview was loaded (the Assessed rule's condition)", () => {
  const items = [item(), item()];
  const complete = buildDashboard(history(items));
  const exact = buildDashboard(history(items, { total: 2 }));
  const partial = buildDashboard(history(items, { total: 3, completed: 3 }));

  assert.equal(complete.historyComplete, true);
  assert.equal(exact.historyComplete, true);
  assert.equal(partial.historyComplete, false);
  assert.equal(buildDashboard(history([])).historyComplete, true);
  // The same condition decides whether Assessed shows.
  for (const model of [complete, exact, partial]) {
    assert.equal(model.stats.some((stat) => stat.key === "assessed"), model.historyComplete);
  }
});

test("incomplete history with an assessment: same selection, with a scope note naming how many were loaded", () => {
  const items = Array.from({ length: 7 }, () => item());
  items[1] = item({ assessment: assessment({ created_at: "2026-12-05T09:00:00Z", overall_score: 58 }) });
  items[4] = item({ assessment: assessment({ created_at: "2026-12-05T18:00:00+05:30", overall_score: 83 }) });
  const model = buildDashboard(history(items, { total: 20, completed: 20 }));

  assert.equal(model.historyComplete, false);
  assert.equal(model.latestAssessment?.interviewId, items[4].id);
  assert.equal(model.latestAssessment?.overall, 83);
  assert.equal(model.latestAssessmentNote, "Latest among your 7 most recent interviews. Older interviews aren't included.");

  const fifty = Array.from({ length: 50 }, () => item());
  fifty[10] = item({ assessment: assessment() });
  assert.equal(
    buildDashboard(history(fifty, { total: 63, completed: 63 })).latestAssessmentNote,
    "Latest among your 50 most recent interviews. Older interviews aren't included."
  );
});

test("incomplete history with no loaded assessment: null, with a scope note, never 'no assessments'", () => {
  const model = buildDashboard(history(Array.from({ length: 50 }, () => item()), { total: 63, completed: 63 }));

  assert.equal(model.latestAssessment, null);
  assert.equal(
    model.latestAssessmentNote,
    "None of your 50 most recent interviews has an assessment. Older interviews aren't included."
  );
});

test("the latest assessment carries scores only, in rubric order, with claim accuracy when assessed", () => {
  const source = item({ objective: "Senior Backend Engineer", assessment: assessment() });
  const latest = buildDashboard(history([source])).latestAssessment;

  assert.deepEqual(latest, {
    interviewId: source.id,
    objective: "Senior Backend Engineer",
    assessedOn: { iso: "2026-12-05T12:30:00Z", text: formatDate("2026-12-05T12:30:00Z") },
    overall: 72,
    dimensions: [
      { key: "technical_knowledge", label: "Technical knowledge", value: 77 },
      { key: "knowledge_depth", label: "Knowledge depth", value: 53 },
      { key: "problem_solving", label: "Problem solving", value: 75 },
      { key: "communication", label: "Communication", value: 86 },
      { key: "resume_claim_accuracy", label: "Resume claim accuracy", value: 75 },
    ],
    claimAccuracy: 75,
    claimNote: null,
    turnsAssessed: 4,
    reportHref: `/results?interviewId=${source.id}`,
  });
  assert.deepEqual(
    latest?.dimensions.map((dimension) => dimension.label),
    DIMENSIONS.map((dimension) => dimension.label)
  );
});

test("a null claim accuracy stays null, is left out of the bars, and is explained", () => {
  const latest = buildDashboard(history([item({ assessment: assessment({ resume_claim_accuracy: null }) })]))
    .latestAssessment;

  assert.equal(latest?.claimAccuracy, null);
  assert.equal(latest?.claimNote, CLAIM_NOT_ASSESSED);
  assert.deepEqual(
    latest?.dimensions.map((dimension) => dimension.key),
    ["technical_knowledge", "knowledge_depth", "problem_solving", "communication"]
  );
});

/* --- Statuses and difficulty ------------------------------------------------------ */

test("known statuses get their label and tone; unknown ones are kept as given, neutral", () => {
  const model = buildDashboard(
    history([
      item({ status: "completed" }),
      item({ status: "in_progress" }),
      item({ status: "created" }),
      item({ status: "archived" }),
      item({ status: "Legacy State" }),
    ])
  );
  assert.deepEqual(
    model.recent.initial.map((row) => row.status),
    [
      { value: "completed", label: "Completed", tone: "supported", known: true },
      { value: "in_progress", label: "In progress", tone: "info", known: true },
      { value: "created", label: "Not started", tone: "neutral", known: true },
      { value: "archived", label: "archived", tone: "neutral", known: false },
      { value: "Legacy State", label: "Legacy State", tone: "neutral", known: false },
    ]
  );
});

test("difficulty reads in plain words", () => {
  const model = buildDashboard(
    history([item({ difficulty: "easy" }), item({ difficulty: "medium" }), item({ difficulty: "hard" })])
  );
  assert.deepEqual(
    model.recent.initial.map((row) => row.difficulty),
    [
      { value: "easy", label: "Easy" },
      { value: "medium", label: "Medium" },
      { value: "hard", label: "Hard" },
    ]
  );
});

/* --- Recent interviews ------------------------------------------------------------ */

test("six rows show at first; the rest of the loaded interviews are kept for Show more, in order", () => {
  assert.equal(RECENT_INITIAL_COUNT, 6);
  const items = Array.from({ length: 9 }, () => item());
  const { recent } = buildDashboard(history(items));

  assert.deepEqual(recent.initial.map((row) => row.id), items.slice(0, 6).map((entry) => entry.id));
  assert.deepEqual(recent.more.map((row) => row.id), items.slice(6).map((entry) => entry.id));
  assert.equal(recent.loadedCount, 9);
  assert.equal(recent.totalCount, 9);
  assert.equal(recent.note, null);
});

test("six or fewer interviews: nothing is held back", () => {
  const { recent } = buildDashboard(history(Array.from({ length: 6 }, () => item())));
  assert.equal(recent.initial.length, 6);
  assert.deepEqual(recent.more, []);
});

test("when more interviews exist than were loaded, the list says so", () => {
  const items = Array.from({ length: 50 }, () => item());
  const { recent } = buildDashboard(history(items, { total: 63, completed: 63 }));
  assert.equal(recent.loadedCount, 50);
  assert.equal(recent.totalCount, 63);
  assert.equal(recent.note, "Showing your 50 most recent of 63 interviews.");
});

test("each row carries what the list shows, with null assessments kept as null", () => {
  const assessed = item({
    objective: "Platform Engineer",
    difficulty: "hard",
    created_at: "2026-12-04T12:00:00Z",
    last_activity_at: "2026-12-04T12:45:00Z",
    answered_count: 1,
    assessment: assessment({ overall_score: 64 }),
  });
  const pending = item({ status: "in_progress", answered_count: 0, assessment: null });
  const [first, second] = buildDashboard(history([assessed, pending])).recent.initial;

  assert.deepEqual(first, {
    id: assessed.id,
    objective: "Platform Engineer",
    difficulty: { value: "hard", label: "Hard" },
    status: { value: "completed", label: "Completed", tone: "supported", known: true },
    started: { iso: "2026-12-04T12:00:00Z", text: formatDate("2026-12-04T12:00:00Z") },
    lastActivity: {
      label: "Last activity",
      date: { iso: "2026-12-04T12:45:00Z", text: formatDate("2026-12-04T12:45:00Z") },
    },
    answeredCount: 1,
    answeredLabel: "1 answer",
    score: 64,
    scoreLabel: "64/100",
    reportHref: `/results?interviewId=${assessed.id}`,
  });
  assert.equal(second.score, null);
  assert.equal(second.scoreLabel, "No assessment yet");
  assert.equal(second.answeredLabel, "0 answers");
});

test("report links use the results route and URL-encode the interview id", () => {
  const plain = item({ id: "6f1c2e9a-0b7d-4c1e-9a55-2d7e8f3b1c40", assessment: assessment() });
  const awkward = item({ id: "a/b?c&d=e f#g" });
  const model = buildDashboard(history([plain, awkward]));

  assert.equal(model.recent.initial[0].reportHref, "/results?interviewId=6f1c2e9a-0b7d-4c1e-9a55-2d7e8f3b1c40");
  assert.equal(model.latestAssessment?.reportHref, "/results?interviewId=6f1c2e9a-0b7d-4c1e-9a55-2d7e8f3b1c40");
  const href = model.recent.initial[1].reportHref;
  assert.equal(href, "/results?interviewId=a%2Fb%3Fc%26d%3De+f%23g");
  assert.equal(new URLSearchParams(href.split("?")[1]).get("interviewId"), "a/b?c&d=e f#g");
});

/* --- Last activity wording -------------------------------------------------------- */

test("last_activity_at is labelled 'Last activity', never as an answer or completion time", () => {
  assert.equal(LAST_ACTIVITY_LABEL, "Last activity");
  const model = buildDashboard(history([item(), item({ status: "in_progress" })]));
  for (const row of [...model.recent.initial, ...model.recent.more]) {
    assert.equal(row.lastActivity.label, "Last activity");
  }
  const serialised = JSON.stringify(model).toLowerCase();
  for (const wording of ["answered at", "answered on", "completed at", "completed on", "submitted", "finished"]) {
    assert.equal(serialised.includes(wording), false, wording);
  }
});

/* --- Resume actions and quick actions --------------------------------------------- */

const RESUME_ACTIONS_FOR_LATEST = [
  { key: "practice", label: "Practice again with this resume", href: setupHref("resume-latest", "candidate-latest") },
  { key: "ats", label: "Check ATS fit", href: analysisHref("resume-latest") },
  { key: "upload", label: "Upload a new resume", href: "/resume/upload" },
];

test("resume actions use the most recent interview that has a resume, and name it as the source", () => {
  const noResume = item({ resume_id: null });
  const latestWithResume = item({
    objective: "Data Engineer",
    created_at: "2026-12-04T12:00:00Z",
    resume_id: "resume-latest",
    candidate_id: "candidate-latest",
  });
  const older = item({ resume_id: "resume-older", candidate_id: "candidate-older" });
  const { resume } = buildDashboard(history([noResume, latestWithResume, older]));

  assert.deepEqual(resume, {
    hasResume: true,
    source: {
      interviewId: latestWithResume.id,
      objective: "Data Engineer",
      started: { iso: "2026-12-04T12:00:00Z", text: formatDate("2026-12-04T12:00:00Z") },
    },
    note: null,
    actions: RESUME_ACTIONS_FOR_LATEST,
  });
});

test("with no known resume in a complete history, only the upload action, with no note", () => {
  for (const h of [history([]), history([item({ resume_id: null }), item({ resume_id: null })])]) {
    const { resume } = buildDashboard(h);
    assert.deepEqual(resume, {
      hasResume: false,
      source: null,
      note: null,
      actions: [{ key: "upload", label: "Upload a resume", href: "/resume/upload" }],
    });
  }
});

test("with no resume in the loaded interviews of an incomplete history, upload only, with a scope note", () => {
  const items = Array.from({ length: 50 }, () => item({ resume_id: null }));
  const { resume } = buildDashboard(history(items, { total: 63, completed: 63 }));

  assert.deepEqual(resume, {
    hasResume: false,
    source: null,
    note: "None of your 50 most recent interviews used a resume. Older interviews aren't included.",
    actions: [{ key: "upload", label: "Upload a resume", href: "/resume/upload" }],
  });
  assert.equal(
    buildDashboard(history([item({ resume_id: null }), item({ resume_id: null })], { total: 4, completed: 4 })).resume.note,
    "None of your 2 most recent interviews used a resume. Older interviews aren't included."
  );
});

test("one loaded interview of an incomplete history: singular wording, same model otherwise", () => {
  const assessed = item({ resume_id: null, assessment: assessment() });
  const withAssessment = buildDashboard(history([assessed], { total: 4, completed: 4 }));
  assert.equal(withAssessment.latestAssessment?.interviewId, assessed.id);
  assert.equal(
    withAssessment.latestAssessmentNote,
    "Latest assessment is from your most recent interview. Older interviews aren't included."
  );
  assert.deepEqual(withAssessment.resume, {
    hasResume: false,
    source: null,
    note: "Your most recent interview didn't use a resume. Older interviews aren't included.",
    actions: [{ key: "upload", label: "Upload a resume", href: "/resume/upload" }],
  });

  const unassessed = buildDashboard(history([item({ assessment: null })], { total: 4, completed: 4 }));
  assert.equal(unassessed.latestAssessment, null);
  assert.equal(
    unassessed.latestAssessmentNote,
    "Your most recent interview has no assessment. Older interviews aren't included."
  );
  // A resume found needs no note, whatever the count.
  assert.equal(unassessed.resume.note, null);
  assert.equal(unassessed.resume.hasResume, true);
});

test("no loaded interviews of a non-empty history: says nothing was loaded, claims nothing else", () => {
  const model = buildDashboard(history([], { total: 3, completed: 3 }));

  assert.equal(model.historyComplete, false);
  assert.equal(model.isEmpty, false);
  assert.equal(model.latestAssessment, null);
  assert.equal(model.latestAssessmentNote, "No interviews were loaded, so no assessment can be shown.");
  assert.deepEqual(model.resume, {
    hasResume: false,
    source: null,
    note: "No interviews were loaded, so no resume can be shown.",
    actions: [{ key: "upload", label: "Upload a resume", href: "/resume/upload" }],
  });
});

test("a resume found in an incomplete history needs no qualifier and keeps its actions", () => {
  const items = Array.from({ length: 50 }, () => item({ resume_id: null }));
  items[30] = item({ resume_id: "resume-latest", candidate_id: "candidate-latest" });
  const model = buildDashboard(history(items, { total: 63, completed: 63 }));

  assert.equal(model.historyComplete, false);
  assert.equal(model.resume.hasResume, true);
  assert.equal(model.resume.source?.interviewId, items[30].id);
  assert.equal(model.resume.note, null);
  assert.deepEqual(model.resume.actions, RESUME_ACTIONS_FOR_LATEST);
});

test("the resume source carries only the interview id, objective and start date", () => {
  const secret = "PRIVATE-CONTENT-MARKER";
  const leaky = {
    ...item({ assessment: assessment() }),
    answer: secret,
    transcript: secret,
    evaluation: secret,
  } as InterviewHistoryItem;
  const { resume } = buildDashboard(history([leaky]));

  assert.deepEqual(Object.keys(resume.source ?? {}).sort(), ["interviewId", "objective", "started"]);
  assert.deepEqual(Object.keys(resume.source?.started ?? {}).sort(), ["iso", "text"]);
  assert.equal(JSON.stringify(resume).includes(secret), false);
});

test("starting an interview uses the existing new-interview route", () => {
  assert.equal(buildDashboard(history([])).startInterviewHref, NEW_INTERVIEW_HREF);
});

/* --- Empty history ---------------------------------------------------------------- */

test("an empty history gives an empty, honest model", () => {
  const model = buildDashboard(history([]));
  assert.equal(model.isEmpty, true);
  assert.equal(model.historyComplete, true);
  assert.equal(model.latestAssessment, null);
  assert.equal(model.latestAssessmentNote, "No assessments yet.");
  assert.deepEqual(model.recent, { initial: [], more: [], loadedCount: 0, totalCount: 0, note: null });
  assert.equal(model.resume.hasResume, false);
  assert.equal(buildDashboard(history([item()])).isEmpty, false);
});

/* --- Privacy and purity ----------------------------------------------------------- */

test("nothing outside the dashboard's fields reaches the model, even if present on the input", () => {
  const secret = "PRIVATE-CONTENT-MARKER";
  const leaky = {
    ...item({ assessment: assessment() }),
    answer: secret,
    transcript: secret,
    answer_analysis: secret,
    evaluation: secret,
  } as InterviewHistoryItem;
  (leaky.assessment as unknown as Record<string, unknown>).summary = secret;
  (leaky.assessment as unknown as Record<string, unknown>).strengths = [secret];

  const model = buildDashboard(history([leaky]));
  const serialised = JSON.stringify(model);

  assert.equal(serialised.includes(secret), false);
  for (const key of ["answer", "transcript", "answer_analysis", "evaluation", "summary", "strengths", "weaknesses", "narrative"]) {
    assert.equal(serialised.includes(`"${key}"`), false, key);
  }
});

test("buildDashboard does not change its input", () => {
  const h = history([item({ assessment: assessment() }), item({ status: "archived" }), ...Array.from({ length: 6 }, () => item())]);
  const before = structuredClone(h);
  buildDashboard(h);
  assert.deepEqual(h, before);
});
