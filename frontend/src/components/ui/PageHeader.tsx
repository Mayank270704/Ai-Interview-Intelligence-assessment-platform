import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  lede?: ReactNode;
  /** At most one primary action; the rest secondary. */
  actions?: ReactNode;
}

/** The page's single h1, with an optional lede capped at reading width. */
export function PageHeader({ title, lede, actions }: PageHeaderProps) {
  return (
    <header className="page-head">
      <h1 className="page-head__title">{title}</h1>
      {lede && <p className="page-head__lede">{lede}</p>}
      {actions && <div className="page-head__actions">{actions}</div>}
    </header>
  );
}
