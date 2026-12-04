import type { ReactNode } from "react";

/*
 * The highlighter is the one bold move in the system, so it has one rule: it
 * only ever marks text quoted from a real source (the resume, an ATS
 * diagnostic, the concept a question probes). Never decoration, never a
 * headline accent.
 */

export function Evidence({ children, soft = false }: { children: ReactNode; soft?: boolean }) {
  return <mark className={soft ? "evidence evidence--soft" : "evidence"}>{children}</mark>;
}

/** A longer passage quoted from the resume. */
export function EvidenceQuote({ children }: { children: ReactNode }) {
  return <blockquote className="evidence-quote">{children}</blockquote>;
}
