"use client";

import { useElapsedSeconds } from "@/hooks/useElapsedSeconds";
import { type SlowStep, formatElapsed, waitingMessage } from "@/services/waiting/messages";

import styles from "./waiting.module.css";

/**
 * What a slow request is doing, chosen by elapsed time (see services/waiting).
 * The text is a polite live region, so it is announced only when it changes;
 * the running clock beside it is hidden from screen readers.
 */
export default function WaitingMessage({ step, active }: { step: SlowStep; active: boolean }) {
  const elapsed = useElapsedSeconds(active);
  if (!active) {
    return <p className="visually-hidden" role="status" aria-live="polite" />;
  }
  return (
    <div className={styles.waiting}>
      <span className="spinner" aria-hidden="true" />
      <p role="status" aria-live="polite">
        {waitingMessage(step, elapsed)}
      </p>
      <span className={styles.clock} aria-hidden="true">
        {formatElapsed(elapsed)}
      </span>
    </div>
  );
}
