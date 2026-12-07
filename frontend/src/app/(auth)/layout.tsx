import { Evidence } from "@/components/ui";

import styles from "./auth.module.css";

/**
 * Shared frame for login and signup: the form, and beside it on wide screens a
 * single worked example of what the product does with a resume. The example is
 * captioned as illustrative; it is not a real candidate.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.page}>
      <div className={styles.form}>{children}</div>

      <figure className={styles.specimen} aria-labelledby="auth-specimen-caption">
        <p className={styles.specimenTitle}>How an interview starts</p>
        <ol className={styles.thread}>
          <li className={styles.step}>
            <p className={styles.stepLabel}>From the resume</p>
            <p className={styles.claim}>
              <Evidence>Cut p95 search latency from 900 ms to 220 ms</Evidence> by moving retrieval to a
              hybrid index.
            </p>
          </li>
          <li className={styles.step}>
            <p className={styles.stepLabel}>The interviewer asks</p>
            <p className={`serif ${styles.question}`}>
              Going from 900 to 220 milliseconds is a big drop. What did the hybrid index give up to get
              there, and how did you measure it?
            </p>
          </li>
        </ol>
        <figcaption id="auth-specimen-caption" className={styles.caption}>
          An illustrative example: claims in your resume become questions, and your answers are
          checked against them.
        </figcaption>
      </figure>
    </main>
  );
}
