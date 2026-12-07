import { ButtonLink, type ButtonVariant, type IconName } from "@/components/ui";
import type { DashboardModel, ResumeAction } from "@/services/dashboard/summary";

import styles from "../dashboard.module.css";

// The page's one primary action is "Start a new interview" in the header.
const PRESENTATION: Record<ResumeAction["key"], { variant: ButtonVariant; icon?: IconName }> = {
  practice: { variant: "secondary", icon: "play" },
  ats: { variant: "secondary", icon: "overview" },
  upload: { variant: "quiet", icon: "upload" },
};

/**
 * Next steps with a resume. Only resumes used in interviews are visible to the
 * dashboard, so this names the interview the resume came from and never says
 * the user has, or hasn't, uploaded one.
 */
export function ResumeActions({ resume }: { resume: DashboardModel["resume"] }) {
  return (
    <section className={`${styles.panel} ${styles.resumePanel}`} aria-labelledby="resume-heading">
      <h2 id="resume-heading" className={styles.sectionTitle}>
        Resume
      </h2>

      {resume.source && (
        <div className={styles.resumeSource}>
          <p className={styles.resumeSourceLabel}>Used in your interview</p>
          <p className={styles.resumeSourceObjective}>&ldquo;{resume.source.objective}&rdquo;</p>
          <p className={styles.resumeSourceDate}>
            Started{" "}
            <time dateTime={resume.source.started.iso}>{resume.source.started.text ?? resume.source.started.iso}</time>
          </p>
        </div>
      )}
      {resume.note && <p className={styles.note}>{resume.note}</p>}
      {!resume.source && !resume.note && (
        <p className={styles.quiet}>Upload a resume to set up an interview grounded in your experience.</p>
      )}

      <ul className={styles.actionList}>
        {resume.actions.map((action) => (
          <li key={action.key}>
            <ButtonLink
              href={action.href}
              variant={PRESENTATION[action.key].variant}
              icon={PRESENTATION[action.key].icon}
              block
            >
              {action.label}
            </ButtonLink>
          </li>
        ))}
      </ul>
    </section>
  );
}
