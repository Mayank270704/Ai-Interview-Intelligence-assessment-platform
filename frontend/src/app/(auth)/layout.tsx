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
        <div className={styles.claim}>
          <p className={styles.source}>From the resume</p>
          <p>
            <Evidence>Cut p95 search latency from 900 ms to 220 ms</Evidence> by moving retrieval to a
            hybrid index.
          </p>
        </div>
        <div className={styles.question}>
          <p className={styles.source}>The interviewer asks</p>
          <p className="serif">
            Going from 900 to 220 milliseconds is a big drop. What did the hybrid index give up to get
            there, and how did you measure it?
          </p>
        </div>
        <figcaption id="auth-specimen-caption" className={styles.caption}>
          An illustrative example: claims in your resume become questions, and your answers are
          checked against them.
        </figcaption>
      </figure>
    </main>
  );
}
