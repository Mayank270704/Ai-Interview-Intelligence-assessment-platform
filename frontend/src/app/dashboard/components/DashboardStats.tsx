import type { DashboardStat, DashboardStatKey } from "@/services/dashboard/summary";

import styles from "../dashboard.module.css";

// A small marker in the matching status ink; presentation only.
const MARKER: Record<DashboardStatKey, string> = {
  total: styles.markTotal,
  completed: styles.markCompleted,
  in_progress: styles.markInProgress,
  not_started: styles.markNotStarted,
  other: styles.markOther,
  assessed: styles.markAssessed,
};

/**
 * The backend's interview counts, exactly as the view model lists them: which
 * rows appear (and whether "Assessed" can be shown at all) is decided there.
 */
export function DashboardStats({ stats }: { stats: readonly DashboardStat[] }) {
  return (
    <section aria-labelledby="stats-heading">
      <h2 id="stats-heading" className="visually-hidden">
        Your interviews at a glance
      </h2>
      <dl className={styles.stats}>
        {stats.map((stat) => (
          <div key={stat.key} className={`${styles.stat} ${MARKER[stat.key]}`}>
            <dt className={styles.statLabel}>{stat.label}</dt>
            <dd className={styles.statValue}>{stat.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
