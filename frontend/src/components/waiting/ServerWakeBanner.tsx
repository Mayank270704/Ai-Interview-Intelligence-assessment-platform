"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { apiBaseUrl } from "@/services/api/client";
import {
  SERVER_SLOW_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
  type ServerState,
  healthUrl,
  watchServerStart,
} from "@/services/waiting/server-wake";

import styles from "./waiting.module.css";

/** Pages that must never contact the server (the public sample is fully static). */
const OFFLINE_PATHS = new Set(["/sample"]);
const PING_TIMEOUT_MS = 30_000;

async function ping(): Promise<boolean> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
  try {
    const response = await fetch(healthUrl(apiBaseUrl), { cache: "no-store", signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

/**
 * Checks the server once when the app opens. If it hasn't answered within three
 * seconds it is most likely waking from sleep, and this says so.
 */
export default function ServerWakeBanner() {
  const pathname = usePathname();
  const offline = OFFLINE_PATHS.has(pathname);
  const [state, setState] = useState<ServerState>("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (offline) {
      return;
    }
    return watchServerStart(
      {
        ping,
        now: () => Date.now(),
        setTimer: (callback, ms) => window.setTimeout(callback, ms),
        clearTimer: (handle) => window.clearTimeout(handle as number),
      },
      setState,
    );
    // Checked when the app opens and on Retry, not on every navigation; leaving
    // the offline sample counts as opening.
  }, [attempt, offline]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  const show = !offline && (state === "slow" || state === "unreachable");
  return (
    <div className={styles.region} role="status" aria-live="polite">
      {show && (
        <div className={styles.banner} data-state={state}>
          {state === "slow" && <span className="spinner" aria-hidden="true" />}
          <p>{state === "slow" ? SERVER_SLOW_MESSAGE : SERVER_UNREACHABLE_MESSAGE}</p>
          {state === "unreachable" && (
            <button type="button" className={styles.retry} onClick={retry}>
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}
