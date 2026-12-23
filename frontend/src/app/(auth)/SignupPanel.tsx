import { SAMPLE } from "@/app/sample/sample-data";
import { displayName, showcaseClaims } from "@/services/auth/showcase";

import styles from "./auth.module.css";

/** Signup's dark side: the public sample report's score and the claims it checked. */
export default function SignupPanel() {
  const score = SAMPLE.assessment.overall_score;
  const claims = showcaseClaims(SAMPLE.interview.knowledge_state?.claim_verifications ?? []);

  return (
    <figure className={styles.signupPanel}>
      <p className={styles.score}>
        <span className={styles.scoreValue}>{score}</span>
        <span className={styles.scoreText}>
          out of 100, and every point traces back to something the candidate said.
        </span>
      </p>

      <h2 className={styles.claimsTitle}>Resume claims, checked</h2>
      <ul className={styles.claims}>
        {claims.map((claim) => (
          <li key={claim.text} className={styles.claimRow}>
            <span>{claim.text}</span>
            <span className={styles.claimTag} data-tone={claim.tone}>
              {claim.label}
            </span>
          </li>
        ))}
      </ul>

      <figcaption className={styles.panelNote}>
        From the sample report. {displayName(SAMPLE.candidate.name)} is a fictional candidate.
      </figcaption>
    </figure>
  );
}
