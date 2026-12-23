"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { interviewFlowSteps, profileHref } from "@/components/flow/interviewFlow";
import {
  Button,
  ButtonLink,
  EmptyState,
  FlowSteps,
  Icon,
  Notice,
  RadioCards,
  SegmentedControl,
  TextField,
} from "@/components/ui";
import UsageNote from "@/components/usage/UsageNote";
import WaitingMessage from "@/components/waiting/WaitingMessage";
import { useAuth } from "@/context/AuthContext";
import { useValidatedField } from "@/hooks/useValidatedField";
import type { QuestionDifficulty } from "@/services/api/types";
import { startInterview } from "@/services/interview";
import {
  DEFAULT_DIFFICULTY,
  DEFAULT_FORMAT,
  DIFFICULTIES,
  FORMATS,
  type InterviewFormat,
  browserRecordingEnvironment,
  difficultyCeilingNote,
  difficultyLabel,
  difficultySuggestionNote,
  formatLabel,
  interviewRoomHref,
  objectiveSuggestions,
  recordingSupport,
  startErrorKind,
  startErrorMessage,
  MAX_OBJECTIVE_CHARS,
  validateObjective,
} from "@/services/interview/setup";
import { listResumes } from "@/services/resume";
import { recallProfile } from "@/services/resume/profile-memory";

import styles from "./setup.module.css";

const UNSUPPORTED_NOTE = "Recording isn't available in this browser. Use Text, or open this page in a current version of Chrome, Edge, Firefox or Safari.";

function Setup({ resumeId }: { resumeId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();

  // Same-visit profile, if the resume was uploaded in this tab (memory only).
  const remembered = recallProfile(user?.id, resumeId);
  const candidateId = searchParams.get("candidateId") ?? remembered?.result.candidate_id ?? null;
  const profile = remembered?.result.profile ?? null;
  const suggestions = objectiveSuggestions(profile);

  const objective = useValidatedField(validateObjective);
  const [difficulty, setDifficulty] = useState<QuestionDifficulty>(DEFAULT_DIFFICULTY);
  const [experience, setExperience] = useState<{
    years: number | null;
    suggested: QuestionDifficulty | null;
  } | null>(null);
  // Once the candidate picks a level, a late-arriving suggestion must not override it.
  const difficultyTouched = useRef(false);
  const [format, setFormat] = useState<InterviewFormat>(DEFAULT_FORMAT);
  const [support, setSupport] = useState<Record<InterviewFormat, boolean>>({ text: true, voice: true, video: true });
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<{ kind: "resume" | "retryable"; message: string } | null>(null);

  // The starting level is suggested from the years of work on the resume. Optional:
  // if the list can't be loaded, the form keeps its default.
  useEffect(() => {
    let cancelled = false;
    listResumes()
      .then((response) => {
        const item = response.items.find((entry) => entry.resume_id === resumeId);
        if (cancelled || !item) {
          return;
        }
        const suggested = item.suggested_difficulty ?? null;
        setExperience({ years: item.experience_years ?? null, suggested });
        if (suggested && !difficultyTouched.current) {
          setDifficulty(suggested);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [resumeId]);

  // Checked after mount (browser APIs); asks for no permission.
  useEffect(() => {
    const detected = recordingSupport(browserRecordingEnvironment());
    setSupport(detected);
    setFormat((current) => (detected[current] ? current : "text"));
  }, []);

  const start = async () => {
    if (submitting) {
      return;
    }
    if (!objective.check()) {
      objective.focus();
      return;
    }
    setSubmitting(true);
    setFailure(null);
    try {
      // Unchanged request: POST /interviews { resume_id, objective, difficulty }.
      const question = await startInterview(resumeId, objective.value.trim(), difficulty);
      // Unchanged navigation; stays in its loading state until the room loads.
      router.push(interviewRoomHref(format, question.interview_id));
    } catch (error) {
      const kind = startErrorKind(error);
      if (kind === "objective" && !objective.check()) {
        // Only possible if the value changed under us; point at the field.
        objective.focus();
      } else {
        // A server 422 for a value that passes here must still be visible:
        // say so in the summary rather than failing silently.
        setFailure({ kind: kind === "objective" ? "retryable" : kind, message: startErrorMessage(error) });
      }
      setSubmitting(false);
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void start();
  };

  const selectedDifficulty = DIFFICULTIES.find((option) => option.value === difficulty);
  const suggestionNote = difficultySuggestionNote(experience?.years, experience?.suggested);
  const ceilingNote = difficultyCeilingNote(experience?.years, difficulty);
  const resumeLabel = profile
    ? (profile.identity.full_name ?? remembered?.fileName ?? "Your resume")
    : "Your saved resume";

  return (
    <>
      <FlowSteps steps={interviewFlowSteps({ resumeId, candidateId })} current="setup" />

      <header className={`page-head ${styles.head}`}>
        <h1 className="page-head__title">Set up your interview</h1>
        <p className="page-head__lede">
          Choose what the interview should focus on and how you want to answer. Questions come from your
          resume and adapt to each answer you give.
        </p>
      </header>

      <form className={styles.layout} onSubmit={handleSubmit} noValidate aria-busy={submitting}>
        <div className={styles.fields}>
          <section className={styles.resume} aria-labelledby="setup-resume">
            <h2 id="setup-resume" className={styles.sectionTitle}>
              Resume
            </h2>
            {profile ? (
              <div className={styles.resumeCard}>
                <Icon name="document" size={22} className={styles.resumeIcon} />
                <div>
                  <p className={styles.resumeName}>{resumeLabel}</p>
                  <p className={styles.muted}>
                    {remembered?.fileName}. {profile.claims.length} claim{profile.claims.length === 1 ? "" : "s"} and{" "}
                    {profile.experience.length} experience entr{profile.experience.length === 1 ? "y" : "ies"} the
                    interview can ask about.
                  </p>
                </div>
                <Link href={profileHref(resumeId, candidateId)} className={styles.resumeLink}>
                  Review profile
                </Link>
              </div>
            ) : (
              <div className={styles.resumeCard}>
                <Icon name="document" size={22} className={styles.resumeIcon} />
                <div>
                  <p className={styles.resumeName}>Your saved resume</p>
                  <p className={styles.muted}>The interview uses the profile extracted when you uploaded it.</p>
                </div>
                <Link href="/resume/upload" className={styles.resumeLink}>
                  Use a different resume
                </Link>
              </div>
            )}
          </section>

          <section aria-labelledby="setup-focus" className={styles.group}>
            <h2 id="setup-focus" className={styles.sectionTitle}>
              Focus
            </h2>
            <TextField
              id="objective"
              label="Role or topic"
              hint="The job you're preparing for, or a subject such as system design."
              placeholder="e.g. Backend engineer"
              autoComplete="off"
              required
              maxLength={MAX_OBJECTIVE_CHARS}
              disabled={submitting}
              error={objective.error}
              {...objective.inputProps}
            />
            {suggestions.length > 0 && (
              <div className={styles.suggestions}>
                <p className={styles.muted} id="suggestions-label">
                  From your resume:
                </p>
                <ul className={styles.suggestionList} aria-labelledby="suggestions-label">
                  {suggestions.map((title) => (
                    <li key={title}>
                      <button
                        type="button"
                        className={styles.suggestion}
                        aria-pressed={objective.value.trim() === title}
                        onClick={() => objective.set(title)}
                        disabled={submitting}
                      >
                        {title}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section aria-labelledby="setup-difficulty-title" className={styles.group}>
            <h2 id="setup-difficulty-title" className={styles.sectionTitle}>
              Difficulty
            </h2>
            <SegmentedControl
              legend="Starting difficulty"
              value={difficulty}
              onChange={(value) => {
                difficultyTouched.current = true;
                setDifficulty(value);
              }}
              disabled={submitting}
              hint="Where the interview starts. It moves up or down one level as you answer."
              options={DIFFICULTIES.map(({ value, label }) => ({ value, label }))}
            />
            <p className={styles.choiceNote} aria-live="polite">
              <strong>{selectedDifficulty?.label}:</strong> {selectedDifficulty?.description}
            </p>
            {suggestionNote && <p className={styles.choiceNote}>{suggestionNote}</p>}
            {ceilingNote && <p className={styles.choiceNote}>{ceilingNote}</p>}
          </section>

          <section aria-labelledby="setup-format-title" className={styles.group}>
            <h2 id="setup-format-title" className={styles.sectionTitle}>
              Format
            </h2>
            <RadioCards
              legend="How you'll answer"
              value={format}
              onChange={setFormat}
              disabled={submitting}
              options={FORMATS.map((option) => ({
                value: option.value,
                label: option.label,
                icon: option.icon,
                description: option.description,
                note: support[option.value] ? option.needs : UNSUPPORTED_NOTE,
                disabled: !support[option.value],
              }))}
            />
            {format !== "text" && (
              <p className={styles.choiceNote}>
                Your browser asks for permission the first time you record an answer.
              </p>
            )}
          </section>
        </div>

        <aside className={styles.summary} aria-labelledby="setup-summary">
          <h2 id="setup-summary" className={styles.sectionTitle}>
            Your interview
          </h2>
          <dl className={styles.summaryList}>
            <div>
              <dt>Focus</dt>
              <dd>{objective.value.trim() || <span className={styles.unset}>Not chosen yet</span>}</dd>
            </div>
            <div>
              <dt>Starts at</dt>
              <dd>{difficultyLabel(difficulty)}</dd>
            </div>
            <div>
              <dt>Format</dt>
              <dd>{formatLabel(format)}</dd>
            </div>
            <div>
              <dt>Resume</dt>
              <dd>{resumeLabel}</dd>
            </div>
          </dl>

          {failure && (
            <Notice
              tone="error"
              title="The interview didn't start"
              actions={
                failure.kind === "resume" ? (
                  <ButtonLink href="/resume/upload" size="sm" variant="secondary">
                    Upload a resume
                  </ButtonLink>
                ) : undefined
              }
            >
              {failure.message}
            </Notice>
          )}

          <UsageNote kind="interviews" />

          <Button type="submit" block loading={submitting}>
            {submitting ? "Starting interview…" : failure?.kind === "retryable" ? "Try again" : "Start interview"}
          </Button>
          <WaitingMessage step="start" active={submitting} />
        </aside>
      </form>
    </>
  );
}

export default function InterviewSetupForm() {
  const searchParams = useSearchParams();
  const resumeId = searchParams.get("resumeId");

  return (
    <main className={styles.page}>
      {resumeId ? (
        <Setup key={resumeId} resumeId={resumeId} />
      ) : (
        <EmptyState
          icon="document"
          title="Choose a resume first"
          headingLevel={1}
          actions={<ButtonLink href="/resume/upload">Upload a resume</ButtonLink>}
        >
          Interviews are built from your resume. Upload it, then choose Set up interview.
        </EmptyState>
      )}
    </main>
  );
}
