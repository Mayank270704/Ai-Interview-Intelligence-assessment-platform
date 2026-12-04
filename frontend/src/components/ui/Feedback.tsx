import type { ReactNode } from "react";

import Icon, { type IconName } from "./Icon";

/* --- Notice: an inline message that says what happened and what to do --- */

type NoticeTone = "error" | "info" | "success";

const NOTICE_ICON: Record<NoticeTone, IconName> = {
  error: "alert",
  info: "info",
  success: "status-supported",
};

interface NoticeProps {
  tone: NoticeTone;
  title?: string;
  children?: ReactNode;
  /** Recovery actions, e.g. a Retry button. */
  actions?: ReactNode;
}

export function Notice({ tone, title, children, actions }: NoticeProps) {
  return (
    <div className={`notice notice--${tone}`} role={tone === "error" ? "alert" : "status"}>
      <Icon name={NOTICE_ICON[tone]} className="notice__icon" />
      <div className="notice__body">
        {title && <p className="notice__title">{title}</p>}
        {children && <div>{children}</div>}
        {actions && <div className="notice__actions">{actions}</div>}
      </div>
    </div>
  );
}

/* --- Empty state: an invitation to act, not a mood ---------------------- */

interface EmptyStateProps {
  icon?: IconName;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  /** Heading level, so the state slots into the page outline correctly. */
  headingLevel?: 1 | 2 | 3;
}

export function EmptyState({ icon, title, children, actions, headingLevel = 2 }: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="empty-state">
      {icon && <Icon name={icon} size={28} className="empty-state__icon" />}
      <Heading className="empty-state__title">{title}</Heading>
      {children && <div className="empty-state__body">{children}</div>}
      {actions && <div className="empty-state__actions">{actions}</div>}
    </div>
  );
}

/* --- Loading ------------------------------------------------------------- */

/** A short wait with a spoken status. For waits over a second on a known
 *  layout, prefer Skeleton blocks shaped like the content. */
export function LoadingState({ label }: { label: string }) {
  return (
    <p className="status-line" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </p>
  );
}

export function Skeleton({ variant = "line", width }: { variant?: "line" | "title" | "block"; width?: string }) {
  return (
    <span
      className={`skeleton skeleton--${variant}`}
      style={width ? { width } : undefined}
      aria-hidden="true"
    />
  );
}
