"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import RequireAuth from "@/components/RequireAuth";
import { NEW_INTERVIEW_HREF } from "@/components/shell/routes";
import { Button, ButtonLink, EmptyState, Notice, Skeleton } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { ApiError } from "@/services/api/client";
import { HistoryFormatError, fetchInterviewHistory } from "@/services/dashboard/history";
import { type DashboardModel, buildDashboard } from "@/services/dashboard/summary";

import { DashboardStats } from "./components/DashboardStats";
import { LatestAssessment } from "./components/LatestAssessment";
import { RecentInterviews } from "./components/RecentInterviews";
import { ResumeActions } from "./components/ResumeActions";
import { YourResumes } from "./components/YourResumes";
import styles from "./dashboard.module.css";

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; title: string; message: string }
  | { kind: "ready"; model: DashboardModel };

/** Says honestly what went wrong; never shows partial or made-up figures. */
function describeError(error: unknown): { title: string; message: string } {
  if (error instanceof HistoryFormatError) {
    return {
      title: "We couldn't read your interview history",
      message:
        "The server's reply wasn't in the expected format, so nothing is shown rather than something wrong. Try again in a moment.",
    };
  }
  if (error instanceof ApiError) {
    // The client's message already distinguishes "can't reach the server",
    // "service unavailable" and an expired session (which also signs you out).
    return { title: "Your interview history couldn't be loaded", message: error.message };
  }
  return {
    title: "Your interview history couldn't be loaded",
    message: "Something went wrong. Try again in a moment.",
  };
}

function LoadingSections() {
  return (
    <div className={styles.loading} aria-busy="true">
      <p className="visually-hidden" role="status">
        Loading your interviews…
      </p>
      <Skeleton variant="block" />
      <div className={styles.overview}>
        <div className={styles.loading}>
          <Skeleton variant="title" />
          <Skeleton variant="block" />
        </div>
        <div className={styles.loading}>
          <Skeleton variant="title" width="40%" />
          <Skeleton variant="line" />
          <Skeleton variant="line" width="70%" />
        </div>
      </div>
      <Skeleton variant="block" />
    </div>
  );
}

function Dashboard() {
  const { user } = useAuth();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  // Only the newest request may update the page; an older, slower reply is ignored.
  const loadToken = useRef(0);

  const load = useCallback(async () => {
    const token = ++loadToken.current;
    setState({ kind: "loading" });
    try {
      const history = await fetchInterviewHistory();
      if (token === loadToken.current) {
        setState({ kind: "ready", model: buildDashboard(history) });
      }
    } catch (error) {
      if (token === loadToken.current) {
        setState({ kind: "error", ...describeError(error) });
      }
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      // Leaving the page: any reply still in flight is ignored.
      loadToken.current += 1;
    };
  }, [load]);

  return (
    <main className={styles.page}>
      <header className={styles.welcome}>
        <div className={styles.welcomeText}>
          <p className={styles.eyebrow}>Interview practice</p>
          <h1 className={styles.title}>Dashboard</h1>
          {user?.email && (
            <p className={styles.signedIn}>
              Signed in as <strong>{user.email}</strong>
            </p>
          )}
        </div>
        <ButtonLink href={NEW_INTERVIEW_HREF} icon="plus" className={styles.primaryAction}>
          Start a new interview
        </ButtonLink>
      </header>

      {state.kind === "loading" && <LoadingSections />}

      {state.kind === "error" && (
        <Notice
          tone="error"
          title={state.title}
          actions={
            <Button size="sm" icon="refresh" onClick={() => void load()}>
              Try again
            </Button>
          }
        >
          {state.message}
        </Notice>
      )}

      {state.kind === "ready" &&
        (state.model.isEmpty ? (
          <div className={styles.emptyPanel}>
            <EmptyState
              icon="document"
              title="No interviews yet"
              actions={<ButtonLink href={state.model.startInterviewHref}>Start with your resume</ButtonLink>}
            >
              Upload your resume to build your candidate profile, then practise a text, voice or video
              interview grounded in it. Your interviews and their assessments will appear here.
            </EmptyState>
          </div>
        ) : (
          <>
            <DashboardStats stats={state.model.stats} />
            <div className={styles.overview}>
              <LatestAssessment
                assessment={state.model.latestAssessment}
                note={state.model.latestAssessmentNote}
              />
              <aside aria-label="Next steps">
                <ResumeActions resume={state.model.resume} />
              </aside>
            </div>
            <RecentInterviews recent={state.model.recent} />
          </>
        ))}

      {/* Loads on its own, so resumes can be managed even if the history failed. */}
      <YourResumes onDeleted={() => void load()} />
    </main>
  );
}

export default function DashboardPage() {
  return (
    <RequireAuth>
      <Dashboard />
    </RequireAuth>
  );
}
