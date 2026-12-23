"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { analysisHref, interviewFlowSteps, setupHref } from "@/components/flow/interviewFlow";
import RequireAuth from "@/components/RequireAuth";
import { ProfilePreview } from "@/components/resume/ProfilePreview";
import { ResumeDropzone } from "@/components/resume/ResumeDropzone";
import styles from "@/components/resume/resume.module.css";
import { Button, ButtonLink, FlowSteps, Icon, Notice } from "@/components/ui";
import PrivacyNotice from "@/components/usage/PrivacyNotice";
import UsageNote from "@/components/usage/UsageNote";
import { useAuth } from "@/context/AuthContext";
import type { ResumeUploadResponse } from "@/services/api/types";
import { uploadResume } from "@/services/resume";
import { recallProfile, rememberProfile } from "@/services/resume/profile-memory";
import {
  checkResumeFile,
  formatFileSize,
  hasPdfSignature,
  notAPdfMessage,
  resumeUploadErrorMessage,
} from "@/services/resume/upload-checks";

import pageStyles from "./upload.module.css";

interface ChosenFile {
  name: string;
  size: number;
}

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; file: ChosenFile }
  | { kind: "done"; file: ChosenFile; result: ResumeUploadResponse }
  | { kind: "error"; message: string };

function formatElapsed(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} s`;
  }
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

function ResumeUpload() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const paramResumeId = searchParams.get("resumeId");
  const paramCandidateId = searchParams.get("candidateId");

  // Returning to this page with ?resumeId= (Back from analysis, or the "Back to
  // your profile" link) shows the profile again if it is still in memory.
  const [phase, setPhase] = useState<Phase>(() => {
    const remembered = recallProfile(user?.id, paramResumeId);
    return remembered
      ? { kind: "done", file: { name: remembered.fileName, size: remembered.fileSize }, result: remembered.result }
      : { kind: "idle" };
  });
  const [elapsed, setElapsed] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  const uploading = phase.kind === "uploading";

  // Elapsed time is the one honest progress signal: the request can't report
  // how far the upload or the analysis has got.
  useEffect(() => {
    if (!uploading) {
      return;
    }
    setElapsed(0);
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [uploading]);

  // Leaving mid-upload would lose the result, so ask first.
  useEffect(() => {
    if (!uploading) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  // The page changes from "upload" to "review"; take focus to the new heading.
  useEffect(() => {
    if (phase.kind === "done") {
      headingRef.current?.focus();
    }
  }, [phase.kind]);

  const fail = (message: string) => {
    setPhase({ kind: "error", message });
    setAnnouncement("");
  };

  const handleSelect = async (file: File) => {
    if (uploading) {
      return;
    }

    const problem = checkResumeFile(file);
    if (problem) {
      fail(problem);
      return;
    }
    // The server checks the bytes, not the name; check the same way here so a
    // renamed .docx is caught before it is sent.
    try {
      const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
      if (!hasPdfSignature(head)) {
        fail(notAPdfMessage(file.name));
        return;
      }
    } catch {
      fail(`"${file.name}" couldn't be read. Choose it again, or export a fresh copy.`);
      return;
    }

    const chosen = { name: file.name, size: file.size };
    setPhase({ kind: "uploading", file: chosen });
    setAnnouncement(`Uploading and reading ${file.name}. This can take a little while.`);

    try {
      const result = await uploadResume(file);
      if (user) {
        rememberProfile(user.id, chosen, result);
      }
      setPhase({ kind: "done", file: chosen, result });
      setAnnouncement("Your profile is ready to review.");
      // Put the IDs in this page's address, so Back from the next page returns
      // to this profile rather than to an empty upload form.
      const params = new URLSearchParams({ resumeId: result.resume_id, candidateId: result.candidate_id });
      router.replace(`/resume/upload?${params.toString()}`, { scroll: false });
    } catch (error) {
      fail(resumeUploadErrorMessage(error, file.name));
    }
  };

  const result = phase.kind === "done" ? phase.result : null;
  // An earlier upload in this account, whose profile is no longer in memory
  // (the page was reloaded). The resume itself is still saved and usable.
  const earlierResumeId = !result && phase.kind === "idle" ? paramResumeId : null;
  const steps = interviewFlowSteps({
    resumeId: result?.resume_id ?? earlierResumeId,
    candidateId: result?.candidate_id ?? paramCandidateId,
  });

  const nextActions = result && (
    <div className={pageStyles.actions}>
      <ButtonLink href={setupHref(result.resume_id, result.candidate_id)}>Set up interview</ButtonLink>
      <ButtonLink href={analysisHref(result.resume_id)} variant="secondary">
        Check ATS score
      </ButtonLink>
    </div>
  );

  return (
    <main className={pageStyles.page}>
      <FlowSteps steps={steps} current="resume" />

      <header className={`page-head ${pageStyles.head}`}>
        <h1 ref={headingRef} tabIndex={-1} className={`page-head__title ${pageStyles.title}`}>
          {result ? "Review your profile" : "Upload your resume"}
        </h1>
        <p className="page-head__lede">
          {result
            ? "This is what we read from your resume. The interview's questions come from it, so check it before you start."
            : "We read your resume to build your candidate profile. The interview then asks about the experience and claims it finds."}
        </p>
      </header>

      {/* One polite status line for screen readers; errors announce as alerts. */}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>

      {phase.kind === "error" && (
        <div className={pageStyles.block}>
          <Notice tone="error" title="Your resume wasn't uploaded">
            {phase.message}
          </Notice>
        </div>
      )}

      {earlierResumeId && (
        <div className={pageStyles.block}>
          <Notice
            tone="info"
            title="Your earlier resume is still saved"
            actions={
              <>
                <ButtonLink href={setupHref(earlierResumeId, paramCandidateId)} size="sm">
                  Set up interview
                </ButtonLink>
                <ButtonLink href={analysisHref(earlierResumeId)} variant="secondary" size="sm">
                  Check ATS score
                </ButtonLink>
              </>
            }
          >
            Its extracted profile is only shown right after uploading, and this page was reloaded since.
            To review the profile again, upload the same PDF. You can also carry on with the saved resume.
          </Notice>
        </div>
      )}

      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className={`${pageStyles.block} ${pageStyles.stack}`}>
          <PrivacyNotice />
          <UsageNote kind="uploads" />
          <ResumeDropzone onSelect={handleSelect} onReject={fail} />
        </div>
      )}

      {phase.kind === "uploading" && (
        <div className={`${styles.fileRow} ${pageStyles.block}`} data-state="uploading" aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          <div>
            <p className={styles.fileName}>{phase.file.name}</p>
            <p className={styles.fileMeta}>
              {formatFileSize(phase.file.size)}. Uploading and reading your resume. Keep this page open.
            </p>
          </div>
          <p className={styles.fileMeta} aria-hidden="true">
            {formatElapsed(elapsed)}
          </p>
          <div className={styles.working} aria-hidden="true" />
        </div>
      )}

      {phase.kind === "done" && result && (
        <>
          <div className={`${styles.fileRow} ${pageStyles.block}`} data-state="done">
            <Icon name="status-supported" size={22} className={styles.fileIcon} />
            <div>
              <p className={styles.fileName}>{phase.file.name}</p>
              <p className={styles.fileMeta}>
                {formatFileSize(phase.file.size)}. Read and saved to your account.
              </p>
            </div>
            <Button
              variant="quiet"
              size="sm"
              icon="upload"
              onClick={() => {
                setPhase({ kind: "idle" });
                router.replace("/resume/upload", { scroll: false });
              }}
            >
              Upload a different resume
            </Button>
          </div>

          {nextActions}

          <div className={pageStyles.profile}>
            <ProfilePreview profile={result.profile} headingId="profile-name" />
          </div>

          <div className={pageStyles.footerActions}>
            <p>Profile looks right?</p>
            {nextActions}
          </div>
        </>
      )}
    </main>
  );
}

export default function ResumeUploadPage() {
  return (
    <RequireAuth>
      <ResumeUpload />
    </RequireAuth>
  );
}
