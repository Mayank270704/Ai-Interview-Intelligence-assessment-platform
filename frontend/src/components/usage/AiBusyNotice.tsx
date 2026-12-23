"use client";

import { useEffect, useState } from "react";

import { onAiBusy } from "@/services/api/client";
import { AI_BUSY_MESSAGE } from "@/services/api/usage-messages";

import styles from "./usage.module.css";

/**
 * Shown while a request waits for AI capacity. The client retries such requests
 * by itself, so this only explains the pause; there is nothing to click.
 */
export default function AiBusyNotice() {
  const [waiting, setWaiting] = useState(0);

  useEffect(
    () =>
      onAiBusy((isWaiting) => {
        setWaiting((count) => Math.max(0, count + (isWaiting ? 1 : -1)));
      }),
    [],
  );

  return (
    <div role="status" aria-live="polite">
      {waiting > 0 && (
        <div className={styles.busy}>
          <span className="spinner" aria-hidden="true" />
          <p>{AI_BUSY_MESSAGE} Your request is queued and will continue in a few seconds.</p>
        </div>
      )}
    </div>
  );
}
