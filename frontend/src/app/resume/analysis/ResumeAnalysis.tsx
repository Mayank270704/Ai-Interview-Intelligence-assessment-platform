"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { interviewFlowSteps, profileHref, setupHref } from "@/components/flow/interviewFlow";
import { Button, ButtonLink, EmptyState, FlowSteps, Notice, Skeleton, TextAreaField } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import type { ATSScoreResponse } from "@/services/api/types";
import { getAtsScore } from "@/services/resume";
import {
  JOB_DESCRIPTION_MAX,
  atsErrorKind,
  atsErrorMessage,
  validateJobDescription,
} from "@/services/resume/ats-explain";
import { recallProfile } from "@/services/resume/profile-memory";

import styles from "./analysis.module.css";
import { AtsResults } from "./AtsResults";

type Status = "scoring" | "done" | "error" | "not-found";

function Analysis({ resumeId }: { resumeId: string }) {
  const { user } = useAuth();
  // candidateId isn't part of this page's URL; the in-memory profile (same
  // visit only) supplies it when available. Setup works with resumeId alone.
  const candidateId = recallProfile(user?.id, resumeId)?.result.candidate_id ?? null;

  const [jobDescription, setJobDescription] = useState("");
  const [jdError, setJdError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("scoring");
  const [result, setResult] = useState<ATSScoreResponse | null>(null);
  const [scoredWith, setScoredWith] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const resultsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const focusResults = useRef(false);
  const lastAttempt = useRef("");
  const autoScored = useRef(false);

  const score = useCallback(
    async (text: string) => {
      lastAttempt.current = text;
      setStatus("scoring");
      setErrorMessage(null);
      setAnnouncement(text.trim() ? "Scoring against the job description." : "Scoring your resume.");
      try {
        const response = await getAtsScore(resumeId, text);
        setResult(response);
        setScoredWith(text.trim());
        setStatus("done");
        setAnnouncement(
          `Scored ${response.ats_score} out of 100 for ${response.mode === "jd_match" ? "match with the job description" : "resume readiness"}.`
        );
      } catch (error) {
        setStatus(atsErrorKind(error) === "not-found" ? "not-found" : "error");
        setErrorMessage(atsErrorMessage(error));
        setAnnouncement("");
      }
    },
    [resumeId]
  );

  // Readiness needs no input and the scorer is deterministic and read-only,
  // so score it straight away instead of making the first step a click.
  useEffect(() => {
    // Once per mount, including under React's development double-invoke.
    if (autoScored.current) {
      return;
    }
    autoScored.current = true;
    void score("");
  }, [score]);

  // Move focus to the results only after a score the candidate asked for.
  useEffect(() => {
    if (status === "done" && focusResults.current) {
      focusResults.current = false;
      resultsHeadingRef.current?.focus();
    }
  }, [status]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (status === "scoring") {
      return;
    }
    const problem = validateJobDescription(jobDescription);
    setJdError(problem);
    if (problem) {
      return;
    }
    focusResults.current = true;
    void score(jobDescription);
  };

  if (status === "not-found") {
    return (
      <EmptyState
        icon="document"
        title="We couldn't find this resume"
        headingLevel={1}
        actions={<ButtonLink href="/resume/upload">Upload a resume</ButtonLink>}
      >
        {errorMessage}
      </EmptyState>
    );
  }

  const trimmed = jobDescription.trim();
  const willMatch = trimmed.length > 0;
  const scoring = status === "scoring";
  const stale = result !== null && trimmed !== scoredWith;

  return (
    <>
      <FlowSteps
        steps={interviewFlowSteps({ resumeId, candidateId, analysisDone: result !== null })}
        current="analysis"
      />

      <header className={`page-head ${styles.head}`}>
        <h1 className="page-head__title">ATS analysis</h1>
        <p className="page-head__lede">
          See how complete your resume is, or how well it matches a job you&apos;re applying for, and what to
          change.
        </p>
        <div className="page-head__actions">
          <ButtonLink href={profileHref(resumeId, candidateId)} variant="quiet" size="sm" icon="arrow-left">
            Back to your profile
          </ButtonLink>
        </div>
      </header>

      <p className="visually-hidden" role="status">
        {announcement}
      </p>

      <div className={styles.layout}>
        <form className={styles.form} onSubmit={handleSubmit} noValidate aria-labelledby="ats-form-title">
          <h2 id="ats-form-title" className={styles.formTitle}>
            Score against a job
          </h2>
          <TextAreaField
            label="Job description"
            optional
            hint="Paste the posting to score how well your resume matches it. Leave it empty to score your resume on its own."
            rows={10}
            value={jobDescription}
            onChange={(event) => {
              setJobDescription(event.target.value);
              if (jdError) {
                setJdError(validateJobDescription(event.target.value));
              }
            }}
            onBlur={() => setJdError(validateJobDescription(jobDescription))}
            error={jdError}
            disabled={scoring}
            spellCheck={false}
          />
          <p className={styles.counter} aria-live="off">
            {trimmed.length.toLocaleString("en")} / {JOB_DESCRIPTION_MAX.toLocaleString("en")} characters
          </p>
          <Button type="submit" block loading={scoring}>
            {scoring ? "Scoring…" : willMatch ? "Score against this job" : "Score readiness"}
          </Button>
          {willMatch && (
            <Button
              variant="quiet"
              size="sm"
              disabled={scoring}
              onClick={() => {
                setJobDescription("");
                setJdError(null);
              }}
            >
              Clear the job description
            </Button>
          )}
        </form>

        <div className={styles.output} aria-busy={scoring}>
          {status === "error" && (
            <Notice
              tone="error"
              title="Your resume wasn't scored"
              actions={
                <Button variant="secondary" size="sm" icon="refresh" onClick={() => void score(lastAttempt.current)}>
                  Try again
                </Button>
              }
            >
              {errorMessage}
            </Notice>
          )}

          {scoring && !result && (
            <div className={styles.loading} aria-hidden="true">
              <Skeleton variant="title" />
              <Skeleton variant="block" />
              <Skeleton width="70%" />
              <Skeleton width="85%" />
            </div>
          )}

          {result && (
            <div className={scoring ? styles.dimmed : undefined}>
              <AtsResults result={result} headingRef={resultsHeadingRef} stale={stale} />
            </div>
          )}
        </div>
      </div>

      {result && (
        <section className={styles.next} aria-labelledby="ats-next">
          <h2 id="ats-next">Ready to practise?</h2>
          <p>The interview asks about the experience and claims in this resume.</p>
          <div className={styles.nextActions}>
            <ButtonLink href={setupHref(resumeId, candidateId)}>Set up interview</ButtonLink>
            <ButtonLink href={profileHref(resumeId, candidateId)} variant="secondary">
              Back to your profile
            </ButtonLink>
          </div>
        </section>
      )}
    </>
  );
}

export default function ResumeAnalysis() {
  const searchParams = useSearchParams();
  const resumeId = searchParams.get("resumeId");

  return (
    <main className={styles.page}>
      {resumeId ? (
        // Keyed so a different resumeId starts fresh rather than mixing results.
        <Analysis key={resumeId} resumeId={resumeId} />
      ) : (
        <EmptyState
          icon="document"
          title="Choose a resume to analyse"
          headingLevel={1}
          actions={<ButtonLink href="/resume/upload">Upload a resume</ButtonLink>}
        >
          This page needs a resume. Upload one, then choose Check ATS score.
        </EmptyState>
      )}
    </main>
  );
}
