import assert from "node:assert/strict";
import { test } from "node:test";

import {
  answersGiven,
  finishOfferText,
  isLastQuestion,
  questionProgressLabel,
  shouldOfferToFinish,
} from "./progress.ts";
import { difficultyCeilingNote, difficultySuggestionNote } from "./setup.ts";

test("progress label names the cap", () => {
  assert.equal(questionProgressLabel(3), "Question 3 of up to 10");
  assert.equal(questionProgressLabel(1, 6), "Question 1 of up to 6");
});

test("finishing is offered after five answers and before the last question", () => {
  assert.equal(answersGiven(1), 0);
  assert.equal(shouldOfferToFinish(5), false); // four answered
  assert.equal(shouldOfferToFinish(6), true); // five answered
  assert.equal(shouldOfferToFinish(9), true);
  assert.equal(shouldOfferToFinish(10), false); // the last question says so itself
  assert.equal(shouldOfferToFinish(6, 4), false);
  assert.match(finishOfferText(6), /answered 5 questions/);
  assert.match(finishOfferText(6), /after question 10/);
});

test("the tenth question is the last", () => {
  assert.equal(isLastQuestion(9), false);
  assert.equal(isLastQuestion(10), true);
  assert.equal(isLastQuestion(3, 3), true);
});

test("the suggestion explains itself from the resume's years", () => {
  assert.equal(difficultySuggestionNote(null, null), null);
  assert.equal(
    difficultySuggestionNote(1.5, "easy"),
    "Suggested Easy: your resume lists about 1.5 years of work (0–2 years).",
  );
  assert.equal(
    difficultySuggestionNote(1, "easy"),
    "Suggested Easy: your resume lists about 1 year of work (0–2 years).",
  );
  assert.equal(
    difficultySuggestionNote(0, "easy"),
    "Suggested Easy: your resume lists no work experience (0–2 years).",
  );
  assert.equal(
    difficultySuggestionNote(3.2, "medium"),
    "Suggested Medium: your resume lists about 3.2 years of work (2–5 years).",
  );
  assert.equal(
    difficultySuggestionNote(8, "hard"),
    "Suggested Hard: your resume lists about 8 years of work (over 5 years).",
  );
});

test("the ceiling note appears only for 0-2 years without Hard", () => {
  assert.match(difficultyCeilingNote(1.5, "easy") ?? "", /stays at Medium or below/);
  assert.match(difficultyCeilingNote(2, "medium") ?? "", /choose Hard/);
  assert.equal(difficultyCeilingNote(1.5, "hard"), null);
  assert.equal(difficultyCeilingNote(3, "easy"), null);
  assert.equal(difficultyCeilingNote(null, "easy"), null);
});
