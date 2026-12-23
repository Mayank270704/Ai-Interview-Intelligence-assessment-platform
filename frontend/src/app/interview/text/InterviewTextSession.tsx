"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import {
  Button,
  ButtonLink,
  ConfirmDialog,
  EmptyState,
  Icon,
  Notice,
  Skeleton,
  TextAreaField,
} from "@/components/ui";
import WaitingMessage from "@/components/waiting/WaitingMessage";
import { useInterview } from "@/hooks/useInterview";
import { ApiError } from "@/services/api/client";
import type { QuestionDifficulty } from "@/services/api/types";
import { completeInterview } from "@/services/interview";
import { browserDraftStorage, clearInterviewDrafts, loadDraft, saveDraft } from "@/services/interview/drafts";
import {
  LAST_QUESTION_TEXT,
  finishOfferText,
  isLastQuestion,
  questionProgressLabel,
  shouldOfferToFinish,
} from "@/services/interview/progress";
import { difficultyLabel } from "@/services/interview/setup";
import {
  MAX_ANSWER_CHARS,
  answerLengthNote,
  countWords,
  isSubmitShortcut,
  submitErrorAdvice,
} from "@/services/interview/text-session";

import styles from "./text-session.module.css";

function resultsHref(interviewId: string): string {
  return `/results?interviewId=${interviewId}`;
}

function Session({ interviewId }: { interviewId: string }) {
  const router = useRouter();
  const {
    status,
    objective,
    question,
    turnId,
    turnNumber,
    maxAnswers,
    difficulty,
    completed,
    submitAnswer,
    errorMessage,
    errorStatus,
    retry,
  } = useInterview(interviewId);

  const [answer, setAnswer] = useState("");
  // The turn whose saved draft has been looked up, so each turn is restored once.
  const [draftCheckedFor, setDraftCheckedFor] = useState<string | null>(null);
  const [received, setReceived] = useState<number | null>(null);
  const [difficultyBefore, setDifficultyBefore] = useState<QuestionDifficulty | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);

  // Synchronous locks: React state guards read values from the last render, so
  // a second Ctrl+Enter or click in the same tick would still get through.
  const inFlight = useRef(false);
  const endInFlight = useRef(false);
  const questionRef = useRef<HTMLHeadingElement | null>(null);
  const focusQuestion = useRef(false);
  // The turn an answer failed on; used to tell whether a reload moved past it.
  const failedTurn = useRef<number | null>(null);

  // An unsent answer saved in this tab (sessionStorage) comes back after a
  // reload. Looked up during render, once per turn, rather than in an effect.
  if (turnId && draftCheckedFor !== turnId && !completed) {
    setDraftCheckedFor(turnId);
    const saved = loadDraft(browserDraftStorage(), interviewId, turnId);
    if (saved && !answer.trim()) {
      setAnswer(saved);
      setAnnouncement("Your unsent answer was restored.");
    }
  }

  const updateAnswer = (text: string) => {
    setAnswer(text);
    if (turnId) {
      saveDraft(browserDraftStorage(), interviewId, turnId, text);
    }
  };

  const submitting = status === "submitting";
  // Loading covers a reload in progress: the turn may be about to change, so
  // nothing can be submitted or ended until it settles.
  const busy = submitting || ending || status === "loading";
  const advice = status === "error" && question ? submitErrorAdvice(errorStatus, errorMessage) : null;

  // After a new question arrives, take focus to it.
  useEffect(() => {
    if (focusQuestion.current && status === "ready") {
      focusQuestion.current = false;
      questionRef.current?.focus();
    }
  }, [status, turnNumber]);

  // A reload that lands on a later turn means the failed answer was saved.
  useEffect(() => {
    if (status !== "ready" || failedTurn.current === null) {
      return;
    }
    if (turnNumber > failedTurn.current) {
      setReceived(failedTurn.current);
      setAnswer("");
      clearInterviewDrafts(browserDraftStorage(), interviewId);
      setAnnouncement(`Your answer to question ${failedTurn.current} was saved. Question ${turnNumber} is ready.`);
      questionRef.current?.focus();
    }
    failedTurn.current = null;
  }, [status, turnNumber, interviewId]);

  // Leaving with an unsent answer loses it; ask first.
  const hasDraft = answer.trim().length > 0 && !completed;
  useEffect(() => {
    if (!hasDraft) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDraft]);

  const submit = async () => {
    const text = answer.trim();
    // A reload-type failure means this turn is stale; resubmitting can't work.
    const stale = advice?.recovery === "reload";
    if (!text || !question || completed || busy || stale || inFlight.current) {
      return;
    }
    inFlight.current = true;
    // A fresh attempt supersedes any earlier failure on this turn.
    failedTurn.current = null;
    const answeredTurn = turnNumber;
    setDifficultyBefore(difficulty);
    setReceived(null);
    // The waiting message announces itself.
    setAnnouncement("");
    try {
      const outcome = await submitAnswer(text);
      if (outcome !== "failed") {
        // Accepted: the saved draft has done its job.
        clearInterviewDrafts(browserDraftStorage(), interviewId);
      }
      if (outcome === "finished") {
        setAnswer("");
        setAnnouncement("Answer received. That was the last question; opening your results.");
        router.push(resultsHref(interviewId));
      } else if (outcome === "next") {
        setAnswer("");
        setReceived(answeredTurn);
        setAnnouncement(`Answer received. Question ${answeredTurn + 1} is ready.`);
        focusQuestion.current = true;
      } else {
        // The answer stays in the editor; the error notice says what to do.
        failedTurn.current = answeredTurn;
        setDifficultyBefore(null);
        setAnnouncement("");
      }
    } finally {
      inFlight.current = false;
    }
  };

  const reload = () => {
    if (failedTurn.current === null) {
      failedTurn.current = turnNumber;
    }
    void retry();
  };

  const endInterview = async () => {
    if (ending || endInFlight.current) {
      return;
    }
    endInFlight.current = true;
    setEnding(true);
    setEndError(null);
    try {
      await completeInterview(interviewId);
      clearInterviewDrafts(browserDraftStorage(), interviewId);
    } catch (error) {
      // As before: an API failure (e.g. already completed) still has results
      // worth showing, so navigation goes ahead.
      if (!(error instanceof ApiError)) {
        endInFlight.current = false;
        setEnding(false);
        setConfirmOpen(false);
        setEndError("The interview couldn't be ended. Try again.");
        return;
      }
    }
    router.push(resultsHref(interviewId));
  };

  /* --- Whole-page states ------------------------------------------------- */

  if (status === "not_found") {
    return (
      <EmptyState
        icon="document"
        title="Interview not found"
        headingLevel={1}
        actions={
          <>
            <ButtonLink href="/dashboard">Go to your dashboard</ButtonLink>
            <ButtonLink href="/resume/upload" variant="secondary">
              Start a new interview
            </ButtonLink>
          </>
        }
      >
        This interview doesn&apos;t exist or isn&apos;t in your account. Check the link, or start a new one.
      </EmptyState>
    );
  }

  if (status === "error" && !question && !completed) {
    return (
      <div className={styles.loadError}>
        <h1>Text interview</h1>
        <Notice
          tone="error"
          title="The interview couldn't be loaded"
          actions={
            <Button variant="secondary" size="sm" icon="refresh" onClick={() => void retry()}>
              Reload interview
            </Button>
          }
        >
          {errorMessage}
        </Notice>
      </div>
    );
  }

  if (status === "loading" && !question && !completed) {
    return (
      <div className={styles.loading} aria-busy="true">
        <p className="visually-hidden" role="status">
          Loading your interview…
        </p>
        <Skeleton width="40%" />
        <Skeleton variant="title" />
        <Skeleton variant="block" />
        <Skeleton variant="block" />
      </div>
    );
  }

  /* --- Interview workspace ----------------------------------------------- */

  const words = countWords(answer);
  const lengthNote = answerLengthNote(answer);
  const lastQuestion = !completed && isLastQuestion(turnNumber, maxAnswers);
  const difficultyChanged = difficultyBefore !== null && difficulty !== null && difficultyBefore !== difficulty;

  return (
    <>
      <p className="visually-hidden" role="status" aria-atomic="true">
        {announcement}
      </p>

      <header className={styles.session}>
        <div className={styles.sessionText}>
          <h1 className={styles.title}>{objective ?? "Text interview"}</h1>
          <ul className={styles.meta} aria-label="Interview status">
            <li>Text interview</li>
            {turnNumber > 0 && !completed && <li>{questionProgressLabel(turnNumber, maxAnswers)}</li>}
            {difficulty && (
              <li>
                Difficulty: {difficultyLabel(difficulty)}
                {difficultyChanged && difficultyBefore && (
                  <span className={styles.changed}> (changed from {difficultyLabel(difficultyBefore)})</span>
                )}
              </li>
            )}
            {completed && <li>Completed</li>}
          </ul>
        </div>
        {completed ? (
          <ButtonLink href={resultsHref(interviewId)}>View results</ButtonLink>
        ) : (
          <Button variant="secondary" onClick={() => setConfirmOpen(true)} disabled={busy} loading={ending}>
            {ending ? "Ending and preparing your assessment…" : "End interview"}
          </Button>
        )}
      </header>

      {endError && (
        <Notice tone="error" title="Still in progress">
          {endError}
        </Notice>
      )}

      {completed ? (
        <section className={styles.complete} aria-labelledby="complete-heading">
          <Icon name="status-supported" size={28} className={styles.completeIcon} />
          <h2 id="complete-heading">This interview is complete</h2>
          <p>
            Your answers are saved and no more can be added. Open your results to see the transcript and
            generate your assessment.
          </p>
          <ButtonLink href={resultsHref(interviewId)}>View results</ButtonLink>
        </section>
      ) : (
        question && (
          <>
            <section className={styles.question} aria-labelledby="current-question">
              <p className={styles.speaker}>Interviewer</p>
              {question.target_concept?.trim() && (
                <p className={styles.topic}>
                  Topic: <span>{question.target_concept}</span>
                </p>
              )}
              <h2 id="current-question" ref={questionRef} tabIndex={-1} className={`serif ${styles.questionText}`}>
                {question.question}
              </h2>
            </section>

            {received !== null && !advice && (
              <p className={styles.received}>
                <Icon name="status-supported" size={18} />
                Your answer to question {received} was received.
              </p>
            )}

            {!advice && shouldOfferToFinish(turnNumber, maxAnswers) && (
              <Notice
                tone="info"
                title="Ready when you are"
                actions={
                  <Button size="sm" variant="secondary" onClick={() => setConfirmOpen(true)} disabled={busy}>
                    Finish and see results
                  </Button>
                }
              >
                {finishOfferText(turnNumber, maxAnswers)}
              </Notice>
            )}

            <form
              className={styles.answer}
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
              noValidate
            >
              <TextAreaField
                id="answer"
                label="Your answer"
                hint="Answer as you would out loud: explain your reasoning and the trade-offs you weighed."
                rows={10}
                maxLength={MAX_ANSWER_CHARS}
                value={answer}
                onChange={(event) => updateAnswer(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    isSubmitShortcut({
                      key: event.key,
                      ctrlKey: event.ctrlKey,
                      metaKey: event.metaKey,
                      isComposing: event.nativeEvent.isComposing,
                    })
                  ) {
                    event.preventDefault();
                    void submit();
                  }
                }}
                disabled={busy}
                placeholder="Type your answer here."
                className={styles.editor}
              />

              {lastQuestion && !advice && <p className={styles.lastQuestion}>{LAST_QUESTION_TEXT}</p>}

              {advice && (
                <Notice
                  tone="error"
                  title={advice.title}
                  // One primary action at a time: after a retryable failure the
                  // main button below becomes "Submit again"; reloading is the
                  // secondary way out. After a reload-type failure, reloading is
                  // the only useful action, so it is primary and Submit is off.
                  actions={
                    <Button
                      size="sm"
                      variant={advice.recovery === "reload" ? "primary" : "secondary"}
                      icon="refresh"
                      onClick={reload}
                    >
                      Reload interview
                    </Button>
                  }
                >
                  {advice.message}
                </Notice>
              )}

              <div className={styles.actions}>
                <div className={styles.status}>
                  <p className={styles.count}>
                    {words} {words === 1 ? "word" : "words"}
                    {lengthNote && ` · ${lengthNote}`}
                  </p>
                  <p className={styles.shortcut}>Ctrl+Enter (⌘+Enter on Mac) submits</p>
                </div>
                <Button
                  type="submit"
                  loading={submitting}
                  disabled={!answer.trim() || busy || advice?.recovery === "reload"}
                >
                  {submitting
                    ? lastQuestion
                      ? "Finishing and preparing your report…"
                      : "Submitting…"
                    : advice?.recovery === "resubmit"
                      ? "Submit again"
                      : lastQuestion
                        ? "Submit and finish"
                        : "Submit answer"}
                </Button>
              </div>
              <WaitingMessage step={lastQuestion ? "finish" : "answer"} active={submitting} />
            </form>
          </>
        )
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="End this interview?"
        tone="danger"
        confirmLabel="End interview"
        cancelLabel="Keep going"
        busy={ending}
        onConfirm={() => void endInterview()}
        onCancel={() => setConfirmOpen(false)}
      >
        You won&apos;t be able to answer more questions.{" "}
        {answer.trim() ? "The answer you're typing hasn't been submitted and won't be saved. " : ""}
        Your assessment is prepared as the interview ends, which can take up to half a minute. You&apos;ll go to
        your results next.
        {ending && <WaitingMessage step="assessment" active />}
      </ConfirmDialog>
    </>
  );
}

export default function InterviewTextSession() {
  const searchParams = useSearchParams();
  const interviewId = searchParams.get("interviewId");

  return (
    <main className={styles.page}>
      {interviewId ? (
        <Session key={interviewId} interviewId={interviewId} />
      ) : (
        <EmptyState
          icon="document"
          title="No interview selected"
          headingLevel={1}
          actions={<ButtonLink href="/dashboard">Go to your dashboard</ButtonLink>}
        >
          Open an interview from its link, or start a new one from your resume.
        </EmptyState>
      )}
    </main>
  );
}
