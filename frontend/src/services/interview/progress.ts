/**
 * How far through an interview the candidate is, and when to offer finishing.
 *
 * The backend caps an interview at max_answers answers (MAX_ANSWERS_PER_INTERVIEW,
 * 10 by default): the last allowed answer finishes the interview and creates the
 * assessment, with no further question. After FINISH_OFFER_AFTER answers there is
 * enough evidence for a useful report, so the page offers to finish early.
 */

export const DEFAULT_MAX_ANSWERS = 10;
export const FINISH_OFFER_AFTER = 5;

/** "Question 3 of up to 10". turnNumber is the 1-based question awaiting an answer. */
export function questionProgressLabel(turnNumber: number, maxAnswers: number = DEFAULT_MAX_ANSWERS): string {
  return `Question ${turnNumber} of up to ${maxAnswers}`;
}

/** Answers given so far while question `turnNumber` is waiting. */
export function answersGiven(turnNumber: number): number {
  return Math.max(0, turnNumber - 1);
}

/** True once enough answers are in for a useful report, but before the last question. */
export function shouldOfferToFinish(turnNumber: number, maxAnswers: number = DEFAULT_MAX_ANSWERS): boolean {
  return answersGiven(turnNumber) >= FINISH_OFFER_AFTER && turnNumber < maxAnswers;
}

/** True when answering this question finishes the interview. */
export function isLastQuestion(turnNumber: number, maxAnswers: number = DEFAULT_MAX_ANSWERS): boolean {
  return turnNumber >= maxAnswers;
}

export function finishOfferText(turnNumber: number, maxAnswers: number = DEFAULT_MAX_ANSWERS): string {
  const given = answersGiven(turnNumber);
  return (
    `You've answered ${given} questions, enough for a useful report. You can finish now, ` +
    `or keep going: the interview ends on its own after question ${maxAnswers}.`
  );
}

export const LAST_QUESTION_TEXT =
  "This is the last question. Submitting your answer finishes the interview and prepares your report.";
