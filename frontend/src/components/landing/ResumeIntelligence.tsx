"use client";

import { useCallback, useEffect, useId, useState, type ReactNode } from "react";

import { useInView } from "./motion";
import styles from "./ResumeIntelligence.module.css";
import {
  DEFAULT_CLAIM,
  RESUME_CLAIMS,
  STEP_COUNT,
  STEP_KINDS,
  announcement,
  lightTimes,
  stepText,
  type ResultTone,
  type ResumeClaim,
  type StepKind,
} from "./resume-model";

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(REDUCED_QUERY).matches
  );
}

/* The sample report's status icons (components/ui/Icon.tsx); neutral has none. */
const TONE_ICON: Partial<Record<ResultTone, ReactNode>> = {
  supported: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.75 2.75L16 10" />
    </>
  ),
  uncertain: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.4a2.5 2.5 0 0 1 4.85.85c0 1.65-2.45 2.15-2.45 3.6" />
      <circle cx="12" cy="17" r="0.4" fill="currentColor" />
    </>
  ),
  unsupported: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </>
  ),
};

function StepContent({ claim, kind }: { claim: ResumeClaim; kind: StepKind }) {
  if (kind === "Extracted") {
    return (
      <>
        <span className={styles.muted}>{claim.extracted.kind}:</span>{" "}
        <span className={styles.value}>{claim.extracted.value}</span>
      </>
    );
  }
  if (kind === "Result") {
    const icon = TONE_ICON[claim.tone];
    return (
      <span className={styles.tag} data-tone={claim.tone}>
        {icon && (
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            {icon}
          </svg>
        )}
        {claim.result}
      </span>
    );
  }
  return <>{stepText(claim, kind)}</>;
}

export default function ResumeIntelligence() {
  const { ref, inView } = useInView<HTMLElement>();
  const labelId = useId();
  const [selected, setSelected] = useState(DEFAULT_CLAIM);
  // Every step is lit on the server and before the first play, so the flow
  // reads in full without scripts. With scripts, CSS dims the steps until the
  // section first plays.
  const [lit, setLit] = useState(STEP_COUNT);
  // Bumped on every play. A new run clears the previous run's timers, so fast
  // repeated clicks always end on the last claim, fully played.
  const [run, setRun] = useState(0);
  // The live region speaks only on click or key press, never on hover, focus
  // or per step. The trailing space alternates so pressing the same claim
  // twice is announced again.
  const [spoken, setSpoken] = useState({ text: "", count: 0 });

  // The claim and the reset to "nothing lit" change in the same render, so two
  // claims' steps are never shown together.
  const play = useCallback((id: string) => {
    setSelected(id);
    setLit(prefersReducedMotion() ? STEP_COUNT : 0);
    setRun((previous) => previous + 1);
  }, []);

  const press = (id: string) => {
    play(id);
    setSpoken((previous) => ({ text: announcement(id), count: previous.count + 1 }));
  };

  // Plays once on its own, the first time the section scrolls into view.
  useEffect(() => {
    if (inView && run === 0) {
      play(selected);
    }
  }, [inView, run, selected, play]);

  // Lights the steps one after another; cleared on restart and on unmount.
  useEffect(() => {
    if (run === 0 || prefersReducedMotion()) {
      return;
    }
    const timers = lightTimes().map((at, index) =>
      window.setTimeout(() => setLit(index + 1), at)
    );
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [run]);

  return (
    <section className={`lp-section ${styles.resume}`} ref={ref}>
      <div className="lp-shell lp-split">
        <div className={styles.flow}>
          <div className={styles.card}>
            <div className={styles.head}>
              <span className={styles.doc} aria-hidden="true" />
              <span>
                <span className={styles.file}>resume.pdf</span>
                <span className={styles.sub}>Skills, projects and claims extracted</span>
              </span>
            </div>
            <p className={styles.label} id={labelId}>
              Claims to check
            </p>
            <div className={styles.claims} role="group" aria-labelledby={labelId}>
              {RESUME_CLAIMS.map((claim) => (
                <button
                  key={claim.id}
                  type="button"
                  className={styles.claim}
                  aria-pressed={claim.id === selected}
                  onClick={() => press(claim.id)}
                >
                  {claim.claim}
                </button>
              ))}
            </div>
          </div>

          <ol
            className={`${styles.steps} ${run > 0 ? styles.played : ""}`}
            aria-label="How the selected claim is checked"
          >
            {STEP_KINDS.map((kind, index) => (
              <li
                key={kind}
                className={styles.step}
                data-kind={kind.toLowerCase()}
                data-lit={index < lit ? "true" : undefined}
              >
                <span className={styles.kind}>{kind}</span>
                {/* Every claim's text sits in the same grid cell, so the row
                    keeps its height when the claim changes. */}
                <span className={styles.texts}>
                  {RESUME_CLAIMS.map((claim) => {
                    const shown = claim.id === selected;
                    return (
                      <span
                        key={claim.id}
                        className={styles.text}
                        data-shown={shown ? "true" : undefined}
                        aria-hidden={shown ? undefined : true}
                      >
                        <StepContent claim={claim} kind={kind} />
                      </span>
                    );
                  })}
                </span>
              </li>
            ))}
          </ol>
          <p className="visually-hidden" role="status" aria-live="polite">
            {spoken.text}
            {spoken.count % 2 === 1 ? "\u00a0" : ""}
          </p>
          <p className="lp-note">Illustrative extraction flow.</p>
        </div>

        <div>
          <span className="lp-eyebrow">Resume intelligence</span>
          <h2 style={{ marginTop: 16 }}>Your resume becomes part of the interview.</h2>
          <p className="lp-lede">
            AI extracts skills, projects, experience and claims—then turns relevant evidence into
            targeted interview questions.
          </p>
          <div className="lp-features">
            <div className="lp-feature">
              <h3>Claims become questions</h3>
              <p>
                A specific claim on your resume is something the interview can return to and probe,
                rather than a line that is read once and scored.
              </p>
            </div>
            <div className="lp-feature">
              <h3>Verified, not assumed</h3>
              <p>
                Each investigated claim ends the interview marked supported, unsupported or still
                uncertain, with the evidence that led there.
              </p>
            </div>
            <div className="lp-feature">
              <h3>ATS diagnostics too</h3>
              <p>
                The same extraction powers resume readiness scoring and job-description matching,
                with structured, actionable diagnostics.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
