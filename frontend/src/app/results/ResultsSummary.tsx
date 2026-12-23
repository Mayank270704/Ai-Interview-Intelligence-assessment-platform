"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { interviewFlowSteps } from "@/components/flow/interviewFlow";
import {
  Button,
  ButtonLink,
  ConfirmDialog,
  EmptyState,
  FlowSteps,
  Notice,
  Skeleton,
  StatusTag,
} from "@/components/ui";
import { ApiError } from "@/services/api/client";
import type { FinalAssessment, InterviewStateResponse } from "@/services/api/types";
import { completeInterview, createAssessment, getAssessment, getInterview } from "@/services/interview";
import {
  type GenerateAdvice,
  type GenerateStage,
  assessmentLoadOutcome,
  formatDate,
  generateErrorAdvice,
  loadErrorMessage,
  plural,
} from "@/services/interview/results";

import WaitingMessage from "@/components/waiting/WaitingMessage";

import { AssessmentReport } from "./AssessmentReport";
import { InterviewRecord } from "./InterviewRecord";
import { InterviewTranscript } from "./InterviewTranscript";
import styles from "./results.module.css";

type LoadState =
  | { kind: "loading" }
  | { kind: "not_found" }
  | { kind: "error"; message: string }
  | { kind: "ready"; interview: InterviewStateResponse };

type AssessmentState =
  | { kind: "checking" }
  | { kind: "none" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; assessment: FinalAssessment };

function Results({ interviewId }: { interviewId: string }) {
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [assessmentState, setAssessmentState] = useState<AssessmentState>({ kind: "checking" });
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<GenerateAdvice | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // Set only while printing, for the printed report's "Printed on" line.
  const [printedOn, setPrintedOn] = useState<string | null>(null);

  // Synchronous lock: a second click in the same tick still sees `generating`
  // as false, and two concurrent requests would race the backend's
  // one-assessment-per-interview constraint.
  const generateLock = useRef(false);
  const assessmentHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const focusAssessment = useRef(false);
  // Ignores responses from a load that a newer load has superseded.
  const loadToken = useRef(0);

  const loadAssessment = useCallback(async () => {
    const token = loadToken.current;
    setAssessmentState({ kind: "checking" });
    try {
      const assessment = await getAssessment(interviewId);
      if (token === loadToken.current) {
        setAssessmentState({ kind: "ready", assessment });
      }
    } catch (error) {
      if (token !== loadToken.current) {
        return;
      }
      setAssessmentState(
        assessmentLoadOutcome(error) === "none"
          ? { kind: "none" }
          : { kind: "failed", message: loadErrorMessage(error, "assessment") }
      );
    }
  }, [interviewId]);

  const loadAll = useCallback(async () => {
    const token = ++loadToken.current;
    // A reload starts from fresh data, so an earlier generation error no longer applies.
    setGenerateError(null);
    setLoad({ kind: "loading" });
    try {
      const interview = await getInterview(interviewId);
      if (token !== loadToken.current) {
        return;
      }
      setLoad({ kind: "ready", interview });
      await loadAssessment();
    } catch (error) {
      if (token !== loadToken.current) {
        return;
      }
      const notFound = error instanceof ApiError && error.status === 404;
      setLoad(
        notFound
          ? { kind: "not_found" }
          : { kind: "error", message: loadErrorMessage(error, "report") }
      );
    }
  }, [interviewId, loadAssessment]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // After an assessment the candidate asked for appears, take focus to it.
  useEffect(() => {
    if (assessmentState.kind === "ready" && focusAssessment.current) {
      focusAssessment.current = false;
      assessmentHeadingRef.current?.focus();
    }
  }, [assessmentState.kind]);

  const interview = load.kind === "ready" ? load.interview : null;
  const completed = interview?.status === "completed";

  // While printing (from the button or the browser's own Print), date the
  // report and give the saved PDF a sensible name; both are undone afterwards,
  // so the page's own title is never changed for good.
  useEffect(() => {
    let savedTitle: string | null = null;
    const before = () => {
      const today = formatDate(new Date().toISOString());
      // Render the date before the browser lays the page out for printing.
      flushSync(() => setPrintedOn(today));
      // Keep the real title if a second beforeprint arrives before afterprint.
      if (savedTitle === null) {
        savedTitle = document.title;
      }
      document.title = today ? `Interview report – ${today}` : "Interview report";
    };
    const after = () => {
      if (savedTitle !== null) {
        document.title = savedTitle;
        savedTitle = null;
      }
      setPrintedOn(null);
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      if (savedTitle !== null) {
        document.title = savedTitle;
      }
    };
  }, []);

  /** Same calls as before, in the same order: complete (409 tolerated), then assess. */
  const generate = async () => {
    if (!interview || generateLock.current) {
      return;
    }
    generateLock.current = true;
    setGenerating(true);
    setGenerateError(null);
    // The waiting message below announces itself; a second announcement would repeat it.
    setAnnouncement("");
    let stage: GenerateStage = "assess";
    try {
      if (interview.status !== "completed") {
        stage = "complete";
        try {
          const updated = await completeInterview(interviewId);
          setLoad({ kind: "ready", interview: updated });
        } catch (error) {
          // Already completed (for example in another tab): carry on, as before.
          if (!(error instanceof ApiError && error.status === 409)) {
            throw error;
          }
        }
      }
      stage = "assess";
      const assessment = await createAssessment(interviewId);
      focusAssessment.current = true;
      setAssessmentState({ kind: "ready", assessment });
      setAnnouncement("Your assessment is ready.");
      if (interview.status !== "completed") {
        // Show the interview's real state now, rather than assuming it.
        getInterview(interviewId)
          .then((fresh) => setLoad({ kind: "ready", interview: fresh }))
          .catch(() => undefined);
      }
    } catch (error) {
      setGenerateError(generateErrorAdvice(error, stage));
      setAnnouncement("");
    } finally {
      generateLock.current = false;
      setGenerating(false);
    }
  };

  /** Never ends an interview without asking: an in-progress one needs confirmation first. */
  const requestGenerate = () => {
    if (!interview || generating || generateLock.current) {
      return;
    }
    if (interview.status !== "completed") {
      setConfirmOpen(true);
      return;
    }
    void generate();
  };

  /* --- Whole-page states ------------------------------------------------- */

  if (load.kind === "loading") {
    return (
      <div className={styles.loading} aria-busy="true">
        <p className="visually-hidden" role="status">
          Loading your interview report…
        </p>
        <Skeleton width="30%" />
        <Skeleton variant="title" />
        <Skeleton variant="block" />
        <Skeleton variant="block" />
      </div>
    );
  }

  if (load.kind === "not_found") {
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

  if (load.kind === "error" || !interview) {
    return (
      <div className={styles.loadError}>
        <h1>Interview report</h1>
        <Notice
          tone="error"
          title="The report couldn't be loaded"
          actions={
            <Button size="sm" icon="refresh" onClick={() => void loadAll()}>
              Try again
            </Button>
          }
        >
          {load.kind === "error" ? load.message : "Something went wrong."}
        </Notice>
      </div>
    );
  }

  /* --- Report -------------------------------------------------------------- */

  const answeredTurns = interview.turns.filter((turn) => turn.answer !== null);
  const startedOn = formatDate(interview.turns[0]?.created_at);

  return (
    <>
      <p className="visually-hidden" role="status" aria-atomic="true">
        {announcement}
      </p>

      <div className={styles.screenOnly}>
        <FlowSteps
          steps={interviewFlowSteps({ resumeId: interview.resume_id }).map((step) =>
            // An interview still in progress isn't a finished step yet.
            step.key === "interview" && !completed ? { ...step, complete: false } : step
          )}
          current="report"
        />
      </div>

      <header className={styles.head}>
        <p className={`${styles.printOnly} ${styles.printBrand}`}>Interview Intelligence</p>
        <div className={styles.titleRow}>
          <h1>Interview report</h1>
          {completed && (
            <div className={styles.printAction}>
              <Button variant="secondary" size="sm" icon="document" onClick={() => window.print()}>
                Print or save as PDF
              </Button>
            </div>
          )}
        </div>
        <p className={styles.objective}>{interview.objective}</p>
        <ul className={styles.meta} aria-label="Interview details">
          <li>
            {completed ? (
              <StatusTag tone="supported">Completed</StatusTag>
            ) : (
              <StatusTag tone="info">In progress</StatusTag>
            )}
          </li>
          <li>{plural(answeredTurns.length, "question answered", "questions answered")}</li>
          {startedOn && <li>Started {startedOn}</li>}
          {printedOn && <li className={styles.printOnly}>Printed {printedOn}</li>}
        </ul>
      </header>

      {!completed && (
        <Notice tone="info" title="This interview is still in progress">
          You can return to it with your browser&apos;s Back button. Generating the assessment ends the
          interview, and you&apos;ll be asked to confirm first.
        </Notice>
      )}

      <section className={styles.block} aria-labelledby="assessment-heading">
        {assessmentState.kind === "ready" ? (
          <AssessmentReport
            assessment={assessmentState.assessment}
            answeredCount={answeredTurns.length}
            headingRef={assessmentHeadingRef}
          />
        ) : (
          <>
            <h2 id="assessment-heading" className={styles.sectionTitle}>
              Assessment
            </h2>

            {assessmentState.kind === "checking" && (
              <div className={styles.loading} aria-hidden="true">
                <Skeleton variant="title" />
                <Skeleton variant="block" />
              </div>
            )}

            {assessmentState.kind !== "checking" && (
              <p className={styles.printOnly}>
                {assessmentState.kind === "failed"
                  ? "The assessment couldn't be loaded when this report was printed."
                  : "No assessment has been generated for this interview."}
              </p>
            )}

            {assessmentState.kind === "failed" && (
              <div className={styles.screenOnly}>
                <Notice
                  tone="error"
                  title="Your assessment couldn't be loaded"
                  actions={
                    <Button size="sm" icon="refresh" onClick={() => void loadAssessment()}>
                      Try again
                    </Button>
                  }
                >
                  {assessmentState.message}
                </Notice>
              </div>
            )}

            {assessmentState.kind === "none" && (
              <div className={styles.generate}>
                <p className={styles.prose}>
                  The assessment scores your answers on technical knowledge, depth, problem solving and
                  communication, and on any resume claims the interviewer checked. It also writes up your
                  strengths and areas to improve.
                </p>

                {answeredTurns.length === 0 ? (
                  <p className={styles.quiet}>Answer at least one question before an assessment can be generated.</p>
                ) : (
                  <>
                    {completed && !generateError && !generating && (
                      <Notice tone="info" title="Your assessment wasn't created automatically">
                        Your interview was saved, but creating its assessment didn&apos;t finish when the interview
                        ended. Try again: an interview only ever gets one assessment, so this can&apos;t create a
                        duplicate.
                      </Notice>
                    )}
                    {generateError && (
                      <Notice
                        tone="error"
                        title={generateError.title}
                        actions={
                          generateError.retryable ? undefined : (
                            <Button size="sm" variant="secondary" icon="refresh" onClick={() => void loadAll()}>
                              Reload the report
                            </Button>
                          )
                        }
                      >
                        {generateError.message}
                      </Notice>
                    )}
                    <div className={styles.generateActions}>
                      <Button
                        onClick={requestGenerate}
                        loading={generating}
                        disabled={generateError !== null && !generateError.retryable}
                      >
                        {generating
                          ? "Generating assessment…"
                          : generateError?.retryable || completed
                            ? "Try again"
                            : "Generate assessment"}
                      </Button>
                      {!generating && (
                        <p className={styles.quiet} aria-live="off">
                          {completed ? "" : "This ends the interview."}
                        </p>
                      )}
                    </div>
                    <WaitingMessage step="assessment" active={generating} />
                  </>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <InterviewRecord knowledge={interview.knowledge_state} />

      <InterviewTranscript turns={interview.turns} />

      <nav className={styles.next} aria-labelledby="next-heading">
        <h2 id="next-heading" className={styles.sectionTitle}>
          What next
        </h2>
        {!completed && (
          <p className={styles.quiet}>
            To keep answering, go back to the interview with your browser&apos;s Back button.
          </p>
        )}
        <div className={styles.nextActions}>
          <ButtonLink href="/resume/upload">Start a new interview</ButtonLink>
          <ButtonLink href="/dashboard" variant="secondary">
            Go to your dashboard
          </ButtonLink>
        </div>
      </nav>

      <ConfirmDialog
        open={confirmOpen}
        title="End the interview and generate your assessment?"
        tone="danger"
        confirmLabel="End and generate"
        cancelLabel="Not yet"
        onConfirm={() => {
          setConfirmOpen(false);
          void generate();
        }}
        onCancel={() => setConfirmOpen(false)}
      >
        This interview is still in progress. Generating the assessment ends it, and no more answers can be
        added. Your {plural(answeredTurns.length, "answer", "answers")} so far will be assessed.
      </ConfirmDialog>
    </>
  );
}

export default function ResultsSummary() {
  const searchParams = useSearchParams();
  const interviewId = searchParams.get("interviewId");

  return (
    <main className={styles.page}>
      {interviewId ? (
        <Results key={interviewId} interviewId={interviewId} />
      ) : (
        <EmptyState
          icon="document"
          title="No interview selected"
          headingLevel={1}
          actions={<ButtonLink href="/dashboard">Go to your dashboard</ButtonLink>}
        >
          Open a report from the end of an interview, or start a new interview from your resume.
        </EmptyState>
      )}
    </main>
  );
}
