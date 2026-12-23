import { Evidence } from "@/components/ui";
import type { InterviewTurn } from "@/services/api/types";
import { type TurnWithFeedback, readTurnFeedback } from "@/services/interview/feedback";

import { AnswerFeedback } from "./AnswerFeedback";
import styles from "./results.module.css";

/**
 * The answered questions in order, each with what the AI interviewer recorded
 * about the answer. Only stored data is shown: the question, its topic, the
 * answer as given (transcribed, for voice and video) and the interviewer's
 * labels and notes. The interviewer's planning for the next question is not.
 */
export function InterviewTranscript({ turns }: { turns: readonly InterviewTurn[] }) {
  // The API returns each turn's stored analysis too; the shared type just doesn't declare it.
  const answered = (turns as readonly TurnWithFeedback[])
    .filter((turn) => turn.answer !== null)
    .map((turn) => ({ turn, ...readTurnFeedback(turn) }));
  const anyHighlighted = answered.some((item) => item.highlighted > 0);

  return (
    <section className={`${styles.block} ${styles.transcriptBlock}`} aria-labelledby="transcript-heading">
      <h2 id="transcript-heading" className={styles.sectionTitle}>
        Question by question
      </h2>

      {answered.length === 0 ? (
        <p className={styles.quiet}>No questions have been answered yet.</p>
      ) : (
        <>
          <div className={styles.transcriptIntro}>
            <p>
              Under each answer is what the AI interviewer recorded about it: its labels, the concepts it noted and its
              notes. These are judgements, not scores. No answer is scored on its own; the assessment&apos;s scores
              combine the evaluated answers.
            </p>
            <p>
              <strong>Evidence weight</strong> is set by a fixed rule, not by the AI, from the passages the analysis
              quoted (each counted once, including those noted under each concept). High when the answer was clearly
              judged correct or incorrect and at least one passage was quoted, or judged partly correct with at least
              three. Medium when something was quoted or a concept was judged but the answer couldn&apos;t be judged
              that clearly; an answer whose correctness couldn&apos;t be judged is never higher than medium. Low when
              nothing could be judged. A wrong answer never counts for less than a right one. The weight decides how
              much the answer counts in the scores.
            </p>
            {anyHighlighted && (
              <p>
                <Evidence>Highlighted</Evidence> passages are ones the analysis cited word for word from your answer.
              </p>
            )}
          </div>

          <ol className={styles.transcript}>
            {answered.map(({ turn, feedback, answer }) => {
              const topic = turn.question.target_concept?.trim();
              return (
                <li key={turn.id} className={styles.turn}>
                  <div className={styles.turnHead}>
                    <h3 className={styles.turnMeta}>
                      Question {turn.turn_number}
                      {/* The gap is visual only (flex); this space keeps the heading's text readable. */}
                      {topic ? (
                        <>
                          {" "}
                          <span className={styles.turnTopic}>Topic: {topic}</span>
                        </>
                      ) : null}
                    </h3>
                    <p className={`serif ${styles.turnQuestion}`}>{turn.question.question}</p>
                  </div>
                  <div className={styles.turnAnswer}>
                    <p className={styles.answerLabel}>Your answer</p>
                    <p className={styles.answerText}>
                      {answer.map((segment, index) =>
                        segment.marked ? (
                          <Evidence key={index}>{segment.text}</Evidence>
                        ) : (
                          <span key={index}>{segment.text}</span>
                        )
                      )}
                    </p>
                  </div>
                  <AnswerFeedback feedback={feedback} turnNumber={turn.turn_number} />
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
