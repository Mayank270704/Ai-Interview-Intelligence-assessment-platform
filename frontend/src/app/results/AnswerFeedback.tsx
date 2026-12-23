import { StatusTag } from "@/components/ui";
import type { AnswerFeedback as Feedback, ConceptNote } from "@/services/interview/feedback";

import styles from "./results.module.css";

/*
 * What the AI interviewer recorded about one answer: its labels, the concepts
 * it noted, and its notes. Labels only, never per-answer numbers (the backend
 * doesn't score answers one by one). Notes are shown as the analysis wrote
 * them, never styled as quotations: usually paraphrases, sometimes exact
 * words. Passages found word for word in the answer are highlighted there.
 */

function ConceptGroup({ title, items }: { title: string; items: readonly ConceptNote[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <div className={styles.feedbackGroup}>
      <h5>{title}</h5>
      <ul className={styles.conceptList}>
        {items.map((item) => (
          <li key={item.concept}>
            <span className={styles.conceptName}>{item.concept}</span>
            {item.notes.length > 0 && (
              <ul className={styles.conceptNotes}>
                {item.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AnswerFeedback({ feedback, turnNumber }: { feedback: Feedback | null; turnNumber: number }) {
  const headingId = `feedback-${turnNumber}-heading`;

  if (!feedback) {
    return <p className={styles.quiet}>No feedback was recorded for this answer.</p>;
  }

  const hasConcepts =
    feedback.demonstrated.length + feedback.missing.length + feedback.incorrect.length + feedback.alsoDiscussed.length >
    0;

  return (
    <section className={styles.feedback} aria-labelledby={headingId}>
      <h4 id={headingId} className={styles.feedbackTitle}>
        How the interviewer judged this answer
      </h4>

      {feedback.source === "evaluation" && (
        <p className={styles.fallbackNote}>
          The interviewer&apos;s own analysis of this answer wasn&apos;t stored. These labels come from the derived
          evaluation instead, which maps the analysis onto fixed labels and has no concept notes or claim checks.
        </p>
      )}

      {(feedback.judgements.length > 0 || feedback.evidenceWeight) && (
        <dl className={styles.judgements}>
          {feedback.judgements.map((judgement) => (
            <div key={judgement.key}>
              <dt>{judgement.label}</dt>
              <dd>{judgement.value}</dd>
            </div>
          ))}
          {feedback.evidenceWeight && (
            <div>
              <dt>Evidence weight</dt>
              <dd>{feedback.evidenceWeight.value}</dd>
            </div>
          )}
        </dl>
      )}

      {hasConcepts && (
        <div className={styles.feedbackGroups}>
          <ConceptGroup title="Came across" items={feedback.demonstrated} />
          <ConceptGroup title="Missing" items={feedback.missing} />
          <ConceptGroup title="Explained incorrectly" items={feedback.incorrect} />
          <ConceptGroup title="Also discussed" items={feedback.alsoDiscussed} />
        </div>
      )}

      {feedback.notes.length > 0 && (
        <div className={styles.feedbackGroup}>
          <h5>The interviewer&apos;s notes</h5>
          <p className={styles.paraphraseNote}>Notes written by the analysis; they may paraphrase your answer.</p>
          <ul className={styles.noteList}>
            {feedback.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {feedback.unsupportedClaims.length > 0 && (
        <div className={styles.feedbackGroup}>
          <h5>Statements without support</h5>
          <ul className={styles.noteList}>
            {feedback.unsupportedClaims.map((claim) => (
              <li key={claim}>{claim}</li>
            ))}
          </ul>
        </div>
      )}

      {feedback.claims.length > 0 && (
        <div className={styles.feedbackGroup}>
          <h5>Resume claims this answer bears on</h5>
          <ul className={styles.claimList}>
            {feedback.claims.map((claim) => (
              <li key={`${claim.claim}|${claim.relationship}`}>
                <StatusTag tone={claim.tone}>{claim.relationship}</StatusTag>
                <span className={styles.claimText}>{claim.claim}</span>
                {claim.note && (
                  <span className={styles.claimNote}>
                    {claim.quoted ? (
                      <>From your answer: &ldquo;{claim.note}&rdquo;</>
                    ) : (
                      <>Interviewer&rsquo;s note: {claim.note}</>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
