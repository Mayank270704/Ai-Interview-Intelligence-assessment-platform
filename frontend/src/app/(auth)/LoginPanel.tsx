import styles from "./auth.module.css";
import VoiceWave from "./VoiceWave";

/** Login's dark side: a resume line, the voice wave, and the question it becomes. */
export default function LoginPanel() {
  return (
    <div className={styles.loginPanel}>
      <div className={styles.panelBlock}>
        <p className={styles.panelLabel}>You wrote on your resume</p>
        <p className={styles.resumeLine}>
          <mark className={styles.resumeMark}>Cut p95 search latency from 900 ms to 220 ms</mark> by moving
          retrieval to a hybrid index.
        </p>
      </div>

      <VoiceWave />

      <div className={styles.panelBlock}>
        <p className={styles.panelLabel}>The interviewer asks</p>
        <p className={styles.question}>
          That&rsquo;s a big drop. What did the hybrid index give up to get there, and how did you measure it?
        </p>
        <p className={styles.panelNote}>An illustrative example, not a real candidate.</p>
      </div>
    </div>
  );
}
