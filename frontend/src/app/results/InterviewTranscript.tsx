import type { InterviewTurn } from "@/services/api/types";

import styles from "./results.module.css";

/**
 * The answered questions in order, from existing interview data only: the
 * question, its topic when recorded, and the answer as given (transcribed, for
 * voice and video). Per-answer evaluations are deliberately not shown here.
 */
export function InterviewTranscript({ turns }: { turns: readonly InterviewTurn[] }) {
  const answered = turns.filter((turn) => turn.answer !== null);

  return (
    <section className={styles.block} aria-labelledby="transcript-heading">
      <h2 id="transcript-heading" className={styles.sectionTitle}>
        Transcript
      </h2>
      {answered.length === 0 ? (
        <p className={styles.quiet}>No questions have been answered yet.</p>
      ) : (
        <ol className={styles.transcript}>
          {answered.map((turn) => {
            const topic = turn.question.target_concept?.trim();
            return (
              <li key={turn.id} className={styles.turn}>
                <p className={styles.turnMeta}>
                  Question {turn.turn_number}
                  {topic ? <span className={styles.turnTopic}>Topic: {topic}</span> : null}
                </p>
                <p className={`serif ${styles.turnQuestion}`}>{turn.question.question}</p>
                <div className={styles.turnAnswer}>
                  <p className={styles.answerLabel}>Your answer</p>
                  <p className={styles.answerText}>{turn.answer}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
