"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { setupHref } from "@/components/flow/interviewFlow";
import { Button, ButtonLink, ConfirmDialog, Notice, Skeleton } from "@/components/ui";
import { ApiError } from "@/services/api/client";
import type { ResumeListItem } from "@/services/api/types";
import { formatDate } from "@/services/interview/results";
import { deleteResume, listResumes } from "@/services/resume";
import { deleteButtonLabel, deletionDone, deletionWarning, resumeLabel } from "@/services/resume/deletion";
import { forgetProfile } from "@/services/resume/profile-memory";

import dashboardStyles from "../dashboard.module.css";
import styles from "./resumes.module.css";

type ListState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; items: ResumeListItem[] };

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The user's resumes, each with the interviews that used it, and a way to delete
 * a resume together with its stored PDF and those interviews. `onDeleted` lets
 * the dashboard reload the interview history the deletion changed.
 */
export function YourResumes({ onDeleted }: { onDeleted: () => void }) {
  const [state, setState] = useState<ListState>({ kind: "loading" });
  const [pending, setPending] = useState<ResumeListItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [outcome, setOutcome] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const loadToken = useRef(0);

  const load = useCallback(async () => {
    const token = ++loadToken.current;
    try {
      const response = await listResumes();
      if (token === loadToken.current) {
        setState({ kind: "ready", items: response.items });
      }
    } catch (error) {
      if (token === loadToken.current) {
        setState({ kind: "error", message: errorText(error, "Your resumes couldn't be loaded. Try again in a moment.") });
      }
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      loadToken.current += 1;
    };
  }, [load]);

  const confirmDelete = async () => {
    if (!pending) {
      return;
    }
    setDeleting(true);
    try {
      const result = await deleteResume(pending.resume_id);
      forgetProfile(pending.resume_id);
      setOutcome({ tone: "success", text: deletionDone(result) });
      setPending(null);
      await load();
      onDeleted();
    } catch (error) {
      setOutcome({
        tone: "error",
        text: errorText(error, "The resume couldn't be deleted. Nothing was removed; try again in a moment."),
      });
      setPending(null);
    } finally {
      setDeleting(false);
    }
  };

  // Nothing to show or delete: the section stays out of the way.
  if (state.kind === "ready" && state.items.length === 0 && !outcome) {
    return null;
  }

  return (
    <section className={dashboardStyles.section} aria-labelledby="resumes-heading">
      <div className={dashboardStyles.sectionHead}>
        <h2 id="resumes-heading" className={dashboardStyles.sectionTitle}>
          Your resumes
        </h2>
        <p className={dashboardStyles.quiet}>
          Deleting a resume also deletes its stored PDF and every interview that used it.
        </p>
      </div>

      {outcome && (
        <Notice tone={outcome.tone} title={outcome.tone === "error" ? "Nothing was deleted" : undefined}>
          {outcome.text}
        </Notice>
      )}

      {state.kind === "loading" && <Skeleton variant="block" />}

      {state.kind === "error" && (
        <Notice
          tone="error"
          actions={
            <Button size="sm" icon="refresh" onClick={() => void load()}>
              Try again
            </Button>
          }
        >
          {state.message}
        </Notice>
      )}

      {state.kind === "ready" && state.items.length > 0 && (
        <ul className={styles.list}>
          {state.items.map((item) => {
            const uploaded = formatDate(item.uploaded_at);
            const label = resumeLabel(item, uploaded);
            return (
              <li key={item.resume_id} className={styles.item}>
                <div className={styles.main}>
                  <p className={styles.name}>{label}</p>
                  <p className={styles.meta}>
                    {uploaded && (
                      <>
                        Uploaded <time dateTime={item.uploaded_at}>{uploaded}</time> ·{" "}
                      </>
                    )}
                    {item.interview_count === 1 ? "1 interview" : `${item.interview_count} interviews`}
                  </p>
                </div>
                <div className={styles.actions}>
                  <ButtonLink href={setupHref(item.resume_id, item.candidate_id)} variant="secondary" size="sm">
                    Set up interview<span className="visually-hidden">: {label}</span>
                  </ButtonLink>
                  <Button
                    variant="quiet"
                    size="sm"
                    onClick={() => {
                      setOutcome(null);
                      setPending(item);
                    }}
                  >
                    Delete<span className="visually-hidden">: {label}</span>
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={pending !== null}
        title="Delete this resume?"
        tone="danger"
        confirmLabel={pending ? deleteButtonLabel(pending) : "Delete"}
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPending(null)}
      >
        {pending && (
          <>
            <p>
              <strong>{resumeLabel(pending, formatDate(pending.uploaded_at))}</strong>
            </p>
            <p>{deletionWarning(pending)}</p>
          </>
        )}
      </ConfirmDialog>
    </section>
  );
}
