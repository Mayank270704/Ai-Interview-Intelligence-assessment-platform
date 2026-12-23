"use client";

import { useEffect, useState } from "react";

/** Whole seconds since `active` last became true; 0 while inactive. */
export function useElapsedSeconds(active: boolean): number {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!active) {
      return;
    }
    const started = Date.now();
    // Reset through the timer, not synchronously, so a restart is one render.
    const reset = window.setTimeout(() => setElapsed(0), 0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => {
      window.clearTimeout(reset);
      window.clearInterval(timer);
    };
  }, [active]);

  return active ? elapsed : 0;
}
