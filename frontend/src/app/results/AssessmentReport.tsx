import { useEffect, useRef } from "react";

import { DimensionBars, Icon, ScoreScale } from "@/components/ui";
import type { FinalAssessment } from "@/services/api/types";
import {
  CLAIM_NOT_ASSESSED,
  CONFIDENCE_WEIGHTS,
  CORRECTED_CLAIM_CAP,
  DIMENSIONS,
  EXAMPLE_LABEL_POINTS,
  averagedDimensionCount,
  dimensionResults,
  formatDate,
  hasInternalFields,
  plainItems,
  plural,
} from "@/services/interview/results";

import styles from "./results.module.css";

/*
 * The stored assessment, exactly as the API returned it. Scores are presented
 * as what they are (the AI interviewer's judgements of each answer, turned into
 * numbers by fixed rules), and the written narrative is labelled as commentary.
 */
export function AssessmentReport({
  assessment,
  answeredCount,
  headingRef,
}: {
  assessment: FinalAssessment;
  answeredCount: number;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const results = dimensionResults(assessment);
  const scored = results.filter((result) => result.value !== null);
  const claimAssessed = assessment.resume_claim_accuracy !== null;
  const averaged = averagedDimensionCount(assessment);
  const generatedOn = formatDate(assessment.created_at);
  const unevaluated = Math.max(0, answeredCount - assessment.turns_assessed);
  // Only plain sentences are shown: never a stored field such as "status=uncertain".
  const strengths = plainItems(assessment.strengths);
  const weaknesses = plainItems(assessment.weaknesses);

  // The methodology is folded on screen but always part of a printed report:
  // open it for printing, then put it back as the reader left it.
  const methodRef = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    // null when not printing; a second beforeprint keeps the first saved state.
    let wasOpen: boolean | null = null;
    const open = () => {
      if (methodRef.current) {
        wasOpen ??= methodRef.current.open;
        methodRef.current.open = true;
      }
    };
    const restore = () => {
      if (methodRef.current && wasOpen !== null) {
        methodRef.current.open = wasOpen;
      }
      wasOpen = null;
    };
    window.addEventListener("beforeprint", open);
    window.addEventListener("afterprint", restore);
    return () => {
      window.removeEventListener("beforeprint", open);
      window.removeEventListener("afterprint", restore);
    };
  }, []);

  return (
    <div className={styles.report}>
      <div className={styles.reportHead}>
        <h2 id="assessment-heading" ref={headingRef} tabIndex={-1} className={styles.sectionTitle}>
          Assessment
        </h2>
        <p className={styles.quiet}>
          Based on {plural(assessment.turns_assessed, "evaluated answer", "evaluated answers")}
          {generatedOn ? `. Generated ${generatedOn}.` : "."}
        </p>
      </div>

      <ScoreScale
        value={assessment.overall_score}
        label={`Overall score: the average of the ${averaged} dimension scores below`}
      />

      <section className={styles.subsection} aria-labelledby="dimensions-heading">
        <h3 id="dimensions-heading">Scores by dimension</h3>
        <DimensionBars
          caption="Scores by dimension, out of 100"
          hideCaption
          rows={scored.map(({ dimension, value }) => ({ label: dimension.label, value: value as number }))}
        />
        {!claimAssessed && (
          <p className={styles.notAssessed}>
            <Icon name="info" size={18} />
            <span>
              <strong>Resume claim accuracy:</strong> {CLAIM_NOT_ASSESSED}
            </span>
          </p>
        )}
      </section>


      <section className={styles.subsection} aria-labelledby="narrative-heading">
        <h3 id="narrative-heading">What the assessment says</h3>
        <p className={styles.provenance}>
          <Icon name="info" size={18} />
          <span>
            Written from the scores and the interviewer&apos;s concept evidence, usually by the AI model. It&apos;s
            commentary on the scores, not a measurement.
          </span>
        </p>
        {!hasInternalFields(assessment.summary) && (
          <p className={`serif ${styles.summary}`}>{assessment.summary}</p>
        )}

        <div className={styles.columns}>
          <div>
            <h4>Strengths</h4>
            {strengths.length > 0 ? (
              <ul className={styles.list}>
                {strengths.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className={styles.quiet}>None listed.</p>
            )}
          </div>
          <div>
            <h4>Areas to improve</h4>
            {weaknesses.length > 0 ? (
              <ul className={styles.list}>
                {weaknesses.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className={styles.quiet}>None listed.</p>
            )}
          </div>
        </div>
      </section>

      {/* Reference material: in print it starts a new page, so the first page is the
          whole summary (overall, dimensions, narrative, strengths, areas to improve). */}
      <section className={`${styles.subsection} ${styles.details}`} aria-labelledby="measures-heading">
        <h3 id="measures-heading">What each score measures</h3>
        <dl className={styles.definitions}>
          {DIMENSIONS.map((dimension) => (
            <div key={dimension.key}>
              <dt>{dimension.label}</dt>
              <dd>
                {dimension.measures}
                {dimension.key === "resume_claim_accuracy" && !claimAssessed && " Not assessed in this interview."}
              </dd>
            </div>
          ))}
        </dl>

        <details className={styles.method} ref={methodRef}>
          <summary>How these scores are calculated</summary>
          <ol>
            <li>
              The AI interviewer judged each of your answers, labelling how technically correct, how deep, how
              well reasoned, how complete and how relevant it was.
            </li>
            <li>
              Fixed rules turn each label into points. For technical correctness:{" "}
              {EXAMPLE_LABEL_POINTS.map(([label, points]) => `${label} ${points}`).join(", ")}. An answer whose
              correctness couldn&apos;t be judged counts as partial.
            </li>
            <li>
              Each answer counts in proportion to how confidently it could be judged: weight{" "}
              {CONFIDENCE_WEIGHTS.map(([level, weight]) => `${weight} for ${level}`).join(", ")}. A fixed rule
              sets it from the passages the analysis quoted, counting each once, including those noted under each
              concept. An answer clearly judged correct or incorrect, with at least one quoted passage, counts in
              full, however short it was; a partly correct one needs three. Answers that couldn&apos;t be judged
              confidently count for less. An answer never counts for less because it was wrong. Each dimension score is that weighted average across your evaluated
              answers.
            </li>
            <li>
              Resume claim accuracy is scored from the AI interviewer&apos;s judgement of each resume claim it
              asked you about directly, not from individual answers. Only a statement that conflicts with a claim
              contradicts it; a vague or off-topic answer leaves it not verified, and saying you don&apos;t know
              when asked about a claim leaves it not supported. If one of your answers contradicted a claim and a
              later answer supported it, the claim is marked &ldquo;Supported after correction&rdquo; and scores at
              most {CORRECTED_CLAIM_CAP}. A contradicted claim that was never corrected keeps its low score. Support
              has to be shown in your own words: an answer supports a claim only when the passage the interviewer
              quotes for it is really in that answer (case, spacing and punctuation aside). Only those passages are
              shown, and if none is, the claim is not verified by that answer. A claim that only came up in an answer, without a question about it, is marked
              &ldquo;Not tested&rdquo;: it is left out of this score and never listed as an area to improve. When
              no claim was asked about directly, this dimension isn&apos;t scored.
            </li>
            <li>
              The overall score is the plain average of the {averaged} dimension scores
              {claimAssessed ? ", including resume claim accuracy" : ""}.
            </li>
          </ol>
          <p>
            The judgements in steps 1 and 4 come from the AI model; turning them into scores is fixed
            arithmetic, so the same judgements always give the same scores. Strengths, areas to improve and the
            summary use the latest state of each concept: one you got wrong and then answered correctly is
            described as &ldquo;recovered after a follow-up&rdquo;, never as an area to improve.
            {unevaluated > 0 &&
              ` ${plural(unevaluated, "of your answers has", "of your answers have")} no evaluation, so ${unevaluated === 1 ? "it isn't" : "they aren't"} counted.`}
          </p>
        </details>
      </section>
    </div>
  );
}
