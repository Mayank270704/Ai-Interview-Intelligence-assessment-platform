"use client";

import { useEffect, useRef, useState } from "react";

import styles from "../auth.module.css";

type CopyState = "idle" | "copied" | "failed";

/**
 * "Or write to <address>" with a Copy button, for visitors with no email app.
 * The button's label changes to "Copied", and a polite live region says so for
 * screen readers. If the browser refuses clipboard access, the address is
 * selected instead, so Ctrl+C (or Cmd+C) copies it.
 */
export default function CopyAddress({ address }: { address: string }) {
  const [state, setState] = useState<CopyState>("idle");
  const addressRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (state !== "copied") {
      return;
    }
    const reset = window.setTimeout(() => setState("idle"), 2500);
    return () => window.clearTimeout(reset);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setState("copied");
    } catch {
      const node = addressRef.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setState("failed");
    }
  };

  return (
    <p className={styles.writeTo}>
      <span>
        Or write to{" "}
        <span ref={addressRef} className={styles.address}>
          {address}
        </span>
      </span>
      <button type="button" className={styles.copyButton} onClick={copy}>
        {state === "copied" ? "Copied" : "Copy"}
        <span className="visually-hidden"> email address</span>
      </button>
      <span className="visually-hidden" role="status" aria-live="polite">
        {state === "copied"
          ? "Email address copied."
          : state === "failed"
            ? "Couldn't copy automatically. The address is selected: press Control C to copy it."
            : ""}
      </span>
    </p>
  );
}
