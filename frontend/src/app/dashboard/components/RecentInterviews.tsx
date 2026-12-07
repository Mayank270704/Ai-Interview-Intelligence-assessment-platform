"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { Button, StatusTag } from "@/components/ui";
import type { DashboardDate, DashboardModel, RecentInterviewRow } from "@/services/dashboard/summary";

import styles from "../dashboard.module.css";

function DateText({ date }: { date: DashboardDate }) {
  return <time dateTime={date.iso}>{date.text ?? date.iso}</time>;
}

function InterviewRow({
  row,
  linkRef,
}: {
  row: RecentInterviewRow;
  linkRef?: React.Ref<HTMLAnchorElement>;
}) {
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <h3 className={styles.rowTitle}>{row.objective}</h3>
        <ul className={styles.rowMeta}>
          <li>
            <span className="visually-hidden">Difficulty: </span>
            <span className={styles.difficulty}>{row.difficulty.label}</span>
          </li>
          <li>
            Started <DateText date={row.started} />
          </li>
          <li>{row.answeredLabel}</li>
          <li>
            {row.lastActivity.label} <DateText date={row.lastActivity.date} />
          </li>
        </ul>
      </div>
      <div className={styles.rowStatus}>
        <StatusTag tone={row.status.tone}>{row.status.label}</StatusTag>
      </div>
      <p className={styles.rowScore}>
        {row.score === null ? (
          <span className={styles.noScore}>{row.scoreLabel}</span>
        ) : (
          <>
            <span className="visually-hidden">Overall score: {row.scoreLabel}</span>
            <span className={styles.score} aria-hidden="true">
              {row.score}
              <small>/100</small>
            </span>
          </>
        )}
      </p>
      <Link ref={linkRef} href={row.reportHref} className={styles.rowLink}>
        View report<span className="visually-hidden">: {row.objective}</span>
        <span className={styles.arrow} aria-hidden="true">
          →
        </span>
      </Link>
    </li>
  );
}

/**
 * The loaded interviews, newest first: the first six, then the rest on request.
 * No "Continue" link -- the interview format isn't stored, so the report page
 * (which explains how to return) is the only honest destination.
 */
export function RecentInterviews({ recent }: { recent: DashboardModel["recent"] }) {
  const [expanded, setExpanded] = useState(false);
  const firstRevealed = useRef<HTMLAnchorElement | null>(null);

  const showMore = () => {
    setExpanded(true);
    // Keyboard users land on the first newly shown interview rather than losing their place.
    requestAnimationFrame(() => firstRevealed.current?.focus());
  };

  return (
    <section className={styles.section} aria-labelledby="recent-heading">
      <div className={styles.recentHead}>
        <h2 id="recent-heading" className={styles.sectionTitle}>
          Recent interviews
        </h2>
        {recent.note && <p className={styles.note}>{recent.note}</p>}
      </div>

      <ol className={styles.interviewList} id="recent-interviews">
        {recent.initial.map((row) => (
          <InterviewRow key={row.id} row={row} />
        ))}
        {expanded &&
          recent.more.map((row, index) => (
            <InterviewRow key={row.id} row={row} linkRef={index === 0 ? firstRevealed : undefined} />
          ))}
      </ol>

      {!expanded && recent.more.length > 0 && (
        <Button
          variant="secondary"
          size="sm"
          className={styles.showMore}
          aria-controls="recent-interviews"
          aria-expanded={false}
          onClick={showMore}
        >
          Show {recent.more.length} more
        </Button>
      )}
    </section>
  );
}
