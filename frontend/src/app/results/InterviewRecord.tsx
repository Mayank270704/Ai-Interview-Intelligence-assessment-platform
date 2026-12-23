import { CLAIM_STATUS, StatusTag } from "@/components/ui";
import type { CandidateKnowledgeState } from "@/services/api/types";
import {
  NOT_TESTED,
  SUPPORTED_AFTER_CORRECTION,
  conceptJudgement,
  confidenceLabel,
  isSupportedAfterCorrection,
  isUntestedClaim,
} from "@/services/interview/results";

import styles from "./results.module.css";

/*
 * What the interviewer recorded while the interview ran: concept judgements,
 * the resume claims it checked, and its running notes. Shown as recorded; the
 * running notes are kept apart from the assessment's own summary.
 */
export function InterviewRecord({ knowledge }: { knowledge: CandidateKnowledgeState }) {
  const { concept_states: concepts, claim_verifications: claims, summary } = knowledge;
  const notes = summary.trim();

  return (
    <section className={styles.block} aria-labelledby="record-heading">
      <div className={styles.reportHead}>
        <h2 id="record-heading" className={styles.sectionTitle}>
          What the interviewer recorded
        </h2>
        <p className={styles.quiet}>
          Judgements the AI interviewer made as the interview went on. The assessment draws on the same
          evidence.
        </p>
      </div>

      <div className={styles.subsection}>
        <h3>Concepts ({concepts.length})</h3>
        {concepts.length === 0 ? (
          <p className={styles.quiet}>No concepts were recorded.</p>
        ) : (
          <ul className={styles.records}>
            {concepts.map((concept, index) => {
              const judgement = conceptJudgement(concept);
              return (
                <li key={`${concept.concept}-${index}`}>
                  <span className={styles.recordName}>{concept.concept}</span>
                  <span className={styles.recordTags}>
                    <StatusTag tone={judgement.tone}>{judgement.label}</StatusTag>
                    <span className={styles.quiet}>{confidenceLabel(concept.confidence)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className={styles.subsection}>
        <h3>Resume claims checked ({claims.length})</h3>
        {claims.length === 0 ? (
          <p className={styles.quiet}>No resume claims were checked, so resume claim accuracy isn&apos;t scored.</p>
        ) : (
          <ul className={styles.records}>
            {claims.map((claim, index) => {
              const status = isUntestedClaim(claim)
                ? { tone: "neutral" as const, label: NOT_TESTED }
                : isSupportedAfterCorrection(claim)
                  ? { tone: "supported" as const, label: SUPPORTED_AFTER_CORRECTION }
                  : (CLAIM_STATUS[claim.status] ?? { tone: "neutral" as const, label: String(claim.status) });
              return (
                <li key={claim.claim_id ?? `${claim.claim_text}-${index}`}>
                  <span className={styles.recordName}>{claim.claim_text}</span>
                  <span className={styles.recordTags}>
                    <StatusTag tone={status.tone}>{status.label}</StatusTag>
                    {!isUntestedClaim(claim) && (
                      <span className={styles.quiet}>{confidenceLabel(claim.confidence)}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {claims.some(isUntestedClaim) && (
          <p className={styles.quiet}>
            {NOT_TESTED}: the claim came up in an answer, but no question asked about it directly. It doesn&apos;t
            count toward resume claim accuracy.
          </p>
        )}
      </div>

      {notes && (
        <div className={styles.subsection}>
          <h3>The interviewer&apos;s running notes</h3>
          <p className={styles.quiet}>
            Updated after each answer during the interview. Separate from the assessment&apos;s summary above.
          </p>
          <p className={styles.notes}>{notes}</p>
        </div>
      )}
    </section>
  );
}
