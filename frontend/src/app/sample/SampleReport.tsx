"use client";

import { useRef } from "react";

import { Button, ButtonLink, Notice, StatusTag } from "@/components/ui";
import { formatDate, plural } from "@/services/interview/results";

import { AssessmentReport } from "../results/AssessmentReport";
import { InterviewRecord } from "../results/InterviewRecord";
import { InterviewTranscript } from "../results/InterviewTranscript";
import styles from "../results/results.module.css";
import { SAMPLE } from "./sample-data";

import sampleStyles from "./sample.module.css";

export default function SampleReport() {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const { candidate, interview, assessment } = SAMPLE;
  const answered = interview.turns.filter((turn) => turn.answer !== null);
  const startedOn = formatDate(interview.turns[0]?.created_at);

  return (
    <main className={styles.page}>
      <header className={styles.head}>
        <p className={`${styles.printOnly} ${styles.printBrand}`}>Interview Intelligence: sample report</p>
        <div className={styles.titleRow}>
          <h1>Sample interview report</h1>
          <div className={styles.printAction}>
            <Button variant="secondary" size="sm" icon="document" onClick={() => window.print()}>
              Print or save as PDF
            </Button>
          </div>
        </div>
        <p className={styles.objective}>{interview.objective}</p>
        <ul className={styles.meta} aria-label="Interview details">
          <li>
            <StatusTag tone="info">Sample</StatusTag>
          </li>
          <li>{plural(answered.length, "question answered", "questions answered")}</li>
          {startedOn && <li>Dated {startedOn}</li>}
        </ul>
      </header>

      <p className={`${styles.printOnly} ${sampleStyles.printNote}`}>
        A sample report: {candidate.name} is not a real person, and the answers were written to show how the
        interview judges them. The scores and summary come from the real pipeline.
      </p>

      <div className={styles.screenOnly}>
        <Notice tone="info" title="A fictional candidate">
          <p className={sampleStyles.noticeText}>
            The candidate, resume and answers were written to show how the interview judges five kinds of
            answer: a strong one, a vague one, a wrong one, the corrected follow-up, and a deep one. Everything
            below them is real output: the per-answer judgements, the knowledge record, the resume claim checks,
            the scores and the summary come from the same code that assesses your interviews. No AI was called
            to make this page, and it isn&apos;t saved anywhere.
          </p>
        </Notice>
      </div>

      <section className={`${styles.screenOnly} ${sampleStyles.candidate}`} aria-labelledby="sample-candidate">
        <h2 id="sample-candidate" className={styles.sectionTitle}>
          The candidate
        </h2>
        <p>
          <strong>{candidate.name}</strong>. {candidate.headline}.
        </p>
        <p className={styles.quiet}>Claims on the resume the interview could check:</p>
        <ul className={sampleStyles.claims}>
          {candidate.claims.map((claim) => (
            <li key={claim}>{claim}</li>
          ))}
        </ul>
      </section>

      <section className={styles.block} aria-labelledby="assessment-heading">
        <AssessmentReport assessment={assessment} answeredCount={answered.length} headingRef={headingRef} />
      </section>
      <InterviewRecord knowledge={interview.knowledge_state} />
      <InterviewTranscript turns={interview.turns} />

      <nav className={styles.next} aria-labelledby="next-heading">
        <h2 id="next-heading" className={styles.sectionTitle}>
          Try it yourself
        </h2>
        <p className={styles.quiet}>Upload your resume and get the same report for your own answers.</p>
        <div className={styles.nextActions}>
          <ButtonLink href="/resume/upload">Start your own interview</ButtonLink>
          <ButtonLink href="/" variant="secondary">
            Back to the home page
          </ButtonLink>
        </div>
      </nav>
    </main>
  );
}
