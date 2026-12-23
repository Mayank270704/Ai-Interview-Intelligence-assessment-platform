"use client";

import { useEffect, useState } from "react";

import { Notice } from "@/components/ui";
import type { UsageStatus } from "@/services/api/types";
import { getUsageStatus } from "@/services/usage";
import { type UsageKind, usageNote } from "@/services/usage/note";

import styles from "./usage.module.css";

/** Today's remaining uploads or interviews. Shows nothing if the status can't be read. */
export default function UsageNote({ kind }: { kind: UsageKind }) {
  const [status, setStatus] = useState<UsageStatus | null>(null);

  useEffect(() => {
    let active = true;
    getUsageStatus()
      .then((value) => {
        if (active) {
          setStatus(value);
        }
      })
      .catch(() => {
        // The request itself is checked again on submit; this line is only a hint.
      });
    return () => {
      active = false;
    };
  }, []);

  const note = status ? usageNote(status, kind) : null;
  if (!note) {
    return null;
  }
  if (note.tone === "blocked") {
    return <Notice tone="info">{note.text}</Notice>;
  }
  return <p className={styles.note}>{note.text}</p>;
}
