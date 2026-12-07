import { ButtonLink, DimensionBars, ScoreScale } from "@/components/ui";
import { plural } from "@/services/interview/results";
import type { DashboardDate, LatestAssessmentView } from "@/services/dashboard/summary";

import styles from "../dashboard.module.css";

function DateText({ date }: { date: DashboardDate }) {
  return <time dateTime={date.iso}>{date.text ?? date.iso}</time>;
}

/**
 * The stored scores of the latest assessment (never its written narrative),
 * with the view model's note on what "latest" covers whenever it gives one.
 * The overall score leads; the dimensions sit beside it for scanning.
 */
export function LatestAssessment({
  assessment,
  note,
}: {
  assessment: LatestAssessmentView | null;
  note: string | null;
}) {
  return (
    <section className={styles.panel} aria-labelledby="latest-heading">
      <div className={styles.panelHead}>
        <h2 id="latest-heading" className={styles.sectionTitle}>
          Latest assessment
        </h2>
        {assessment && (
          <ul className={styles.assessmentMeta}>
            <li>
              Assessed <DateText date={assessment.assessedOn} />
            </li>
            <li>Based on {plural(assessment.turnsAssessed, "evaluated answer", "evaluated answers")}</li>
          </ul>
        )}
      </div>

      {assessment && (
        <div className={styles.assessmentBody}>
          <div className={styles.assessmentLead}>
            <p className={`${styles.objective} ${styles.assessmentObjective}`}>{assessment.objective}</p>
            <ScoreScale value={assessment.overall} label="Overall score" />
            <ButtonLink
              href={assessment.reportHref}
              variant="secondary"
              size="sm"
              icon="document"
              className={styles.reportLink}
            >
              Open full report<span className="visually-hidden">: {assessment.objective}</span>
            </ButtonLink>
          </div>
          <div className={styles.dimensions}>
            <p className={styles.dimensionsTitle} aria-hidden="true">
              By dimension
            </p>
            <DimensionBars
              caption={`Scores by dimension for ${assessment.objective}, out of 100`}
              hideCaption
              rows={assessment.dimensions.map((dimension) => ({ label: dimension.label, value: dimension.value }))}
            />
            {assessment.claimNote && <p className={styles.quiet}>{assessment.claimNote}</p>}
          </div>
        </div>
      )}

      {note && <p className={styles.note}>{note}</p>}

      {!assessment && (
        <p className={styles.quiet}>Assessments are generated from an interview&apos;s report page.</p>
      )}
    </section>
  );
}
