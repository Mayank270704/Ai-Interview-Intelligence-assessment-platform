import { EvidenceQuote, Icon, ScoreScale, StatusTag } from "@/components/ui";
import type { ATSDiagnostic, ATSScoreResponse } from "@/services/api/types";
import {
  DIAGNOSTIC_GROUPS,
  type DiagnosticGroup,
  JD_TERM_LIMIT,
  MODE_COPY,
  SIGNALS,
  type Signal,
  affectedTextIsResumeQuote,
  diagnosticGroup,
  diagnosticIsScored,
  isNoGapsSuggestion,
  parseSectionFeedback,
  suggestionReason,
} from "@/services/resume/ats-explain";

import styles from "./analysis.module.css";

/*
 * Everything shown here comes from the API response. The explanations around
 * it describe the backend's fixed rules; no number is computed or estimated.
 */

function FeedbackLines({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) {
    return <p className={styles.quiet}>No feedback was returned for this part.</p>;
  }
  return (
    <ul className={styles.lines}>
      {lines.map((line, index) => (
        <li key={`${index}-${line}`}>{line}</li>
      ))}
    </ul>
  );
}

function SectionChecklist({ lines }: { lines: readonly string[] }) {
  const { present, missing, other } = parseSectionFeedback(lines);
  return (
    <div className={styles.checklist}>
      {missing.length > 0 && (
        <div>
          <p className={styles.checkHead}>Missing ({missing.length})</p>
          <ul className={styles.checks}>
            {missing.map((name) => (
              <li key={name} data-state="missing">
                <Icon name="status-unsupported" size={18} />
                {name}
              </li>
            ))}
          </ul>
        </div>
      )}
      {present.length > 0 && (
        <div>
          <p className={styles.checkHead}>Present ({present.length})</p>
          <ul className={styles.checks}>
            {present.map((name) => (
              <li key={name} data-state="present">
                <Icon name="status-supported" size={18} />
                {name}
              </li>
            ))}
          </ul>
        </div>
      )}
      {other.length > 0 && <FeedbackLines lines={other} />}
      {lines.length === 0 && <FeedbackLines lines={[]} />}
    </div>
  );
}

function TermList({ title, terms, found }: { title: string; terms: readonly string[]; found: boolean }) {
  return (
    <div className={styles.terms}>
      <p className={styles.checkHead}>
        <Icon name={found ? "status-supported" : "status-unsupported"} size={18} />
        {title} ({terms.length})
      </p>
      {terms.length > 0 ? (
        <ul className="token-list" aria-label={title}>
          {terms.map((term) => (
            <li key={term} className="token">
              {term}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.quiet}>None.</p>
      )}
    </div>
  );
}

function KeywordMatch({ result }: { result: ATSScoreResponse }) {
  const total = result.matched_keywords.length + result.missing_keywords.length;
  if (total === 0) {
    return (
      <p className={styles.quiet}>
        No significant terms were found in the job description to compare, so this part counts as fully
        met. Paste the full posting, including its requirements, for a meaningful match.
      </p>
    );
  }
  return (
    <div className={styles.keywordBlock}>
      <p>
        {result.matched_keywords.length} of {total} key terms from the job description appear in your resume.
      </p>
      <div className={styles.termColumns}>
        <TermList title="Found in your resume" terms={result.matched_keywords} found />
        <TermList title="Not found" terms={result.missing_keywords} found={false} />
      </div>
      {(result.matched_skills.length > 0 || result.missing_skills.length > 0) && (
        <details className={styles.details}>
          <summary>Which of these are in your skills list</summary>
          <p className={styles.quiet}>
            Separate from the score: whether each term appears in the skills and technologies you list,
            rather than anywhere in the resume.
          </p>
          <div className={styles.termColumns}>
            <TermList title="Listed as a skill" terms={result.matched_skills} found />
            <TermList title="Not listed as a skill" terms={result.missing_skills} found={false} />
          </div>
        </details>
      )}
      <p className={styles.method}>
        How matching works: up to {JD_TERM_LIMIT} of the job description&apos;s most frequent significant
        words and phrases are taken, after common words and job-ad boilerplate are removed. A term counts
        as found when it appears as a whole word in your summary, skills, technologies, languages, job
        titles, descriptions, projects or claims. It&apos;s plain text matching, so synonyms don&apos;t
        count.
      </p>
    </div>
  );
}

function SignalFindings({ signal, result }: { signal: Signal; result: ATSScoreResponse }) {
  let body;
  if (signal.feedback === "section_feedback") {
    body = <SectionChecklist lines={result.section_feedback} />;
  } else if (signal.feedback === "keywords") {
    body = <KeywordMatch result={result} />;
  } else if (signal.feedback === null) {
    body = <p className={styles.quiet}>This part has no separate feedback in the analysis.</p>;
  } else {
    body = <FeedbackLines lines={result[signal.feedback]} />;
  }
  return (
    <li className={styles.signal}>
      <h3>{signal.label}</h3>
      <p className={styles.method}>{signal.rule}</p>
      {body}
    </li>
  );
}

function DiagnosticItem({ diagnostic, mode }: { diagnostic: ATSDiagnostic; mode: ATSScoreResponse["mode"] }) {
  const scored = diagnosticIsScored(diagnostic.type, mode);
  const quote = diagnostic.affected_text?.trim();
  return (
    <li className={styles.diagnostic}>
      <div className={styles.diagnosticHead}>
        <p className={styles.diagnosticText}>{diagnostic.explanation}</p>
        <div className={styles.tags}>
          {diagnostic.section && <span className="token">{diagnostic.section.replace(/_/g, " ")}</span>}
          {scored === true && <StatusTag tone="info">Counts toward the score</StatusTag>}
          {scored === false && <StatusTag tone="neutral">Not part of the score</StatusTag>}
        </div>
      </div>
      {quote &&
        (affectedTextIsResumeQuote(diagnostic.type) ? (
          <EvidenceQuote>{quote}</EvidenceQuote>
        ) : (
          <ul className="token-list" aria-label="Terms">
            {quote.split(/,\s*/).map((term) => (
              <li key={term} className="token">
                {term}
              </li>
            ))}
          </ul>
        ))}
      <p className={styles.fix}>
        <span className={styles.fixLabel}>How to fix it: </span>
        {diagnostic.actionable_fix}
      </p>
    </li>
  );
}

function Diagnostics({ result }: { result: ATSScoreResponse }) {
  const groups = new Map<DiagnosticGroup, ATSDiagnostic[]>();
  for (const diagnostic of result.diagnostics) {
    const group = diagnosticGroup(diagnostic.type);
    groups.set(group, [...(groups.get(group) ?? []), diagnostic]);
  }
  const order: DiagnosticGroup[] = ["missing", "incomplete", "job", "formatting", "other"];

  return (
    <section className={styles.block} aria-labelledby="ats-diagnostics">
      <h2 id="ats-diagnostics">
        Issues found
        {result.diagnostics.length > 0 && <span className={styles.count}> ({result.diagnostics.length})</span>}
      </h2>
      {result.diagnostics.length === 0 ? (
        <p className={styles.allClear}>
          <Icon name="status-supported" size={20} />
          The checks found no issues.
        </p>
      ) : (
        order
          .filter((group) => groups.has(group))
          .map((group) => (
            <div key={group} className={styles.group}>
              <h3>{DIAGNOSTIC_GROUPS[group].title}</h3>
              <p className={styles.method}>{DIAGNOSTIC_GROUPS[group].description}</p>
              <ul className={styles.diagnostics}>
                {groups.get(group)!.map((diagnostic, index) => (
                  <DiagnosticItem key={`${diagnostic.type}-${index}`} diagnostic={diagnostic} mode={result.mode} />
                ))}
              </ul>
            </div>
          ))
      )}
      <p className={styles.method}>
        These checks read the structured profile extracted from your PDF. They don&apos;t check spelling or
        the visual layout of the original file.
      </p>
    </section>
  );
}

function Suggestions({ result }: { result: ATSScoreResponse }) {
  const actionable = result.suggestions.filter((suggestion) => !isNoGapsSuggestion(suggestion));
  return (
    <section className={styles.block} aria-labelledby="ats-suggestions">
      <h2 id="ats-suggestions">What to improve</h2>
      {actionable.length === 0 ? (
        <p className={styles.allClear}>
          <Icon name="status-supported" size={20} />
          No major gaps were identified for this score.
        </p>
      ) : (
        <ul className={styles.suggestions}>
          {actionable.map((suggestion) => {
            const reason = suggestionReason(suggestion, result.mode);
            return (
              <li key={suggestion}>
                <p className={styles.suggestion}>{suggestion}</p>
                {reason && (
                  <p className={styles.reason}>
                    <span className={styles.fixLabel}>Why it matters: </span>
                    {reason}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function AtsResults({
  result,
  headingRef,
  stale,
}: {
  result: ATSScoreResponse;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  /** The job description was edited after this score was produced. */
  stale: boolean;
}) {
  const copy = MODE_COPY[result.mode];
  const signals = SIGNALS[result.mode];

  return (
    <div className={styles.results}>
      <section className={styles.overview} aria-labelledby="ats-overview">
        <h2 id="ats-overview" ref={headingRef} tabIndex={-1} className={styles.overviewTitle}>
          {copy.label}
        </h2>
        {stale && (
          <p className={styles.stale} role="note">
            <Icon name="info" size={18} />
            You&apos;ve changed the job description since this score. Score again to update it.
          </p>
        )}
        <ScoreScale value={result.ats_score} label={copy.scoreLabel} />
        <p className={styles.summary}>{copy.summary}</p>
        <details className={styles.details}>
          <summary>How this score is calculated</summary>
          <p>
            The score is the plain average of the five parts below, each counting for a fifth. Every
            part is measured with fixed rules on the profile extracted from your resume; no AI judgement
            is involved, so the same resume and job description always get the same score.
          </p>
          <p>
            It&apos;s this platform&apos;s own score. It isn&apos;t produced by, and doesn&apos;t predict
            the result of, any commercial applicant tracking system. Only the overall score is reported;
            the parts show what each one found.
          </p>
        </details>
      </section>

      <section className={styles.block} aria-labelledby="ats-signals">
        <h2 id="ats-signals">What each part found</h2>
        <ul className={styles.signals}>
          {signals.map((signal) => (
            <SignalFindings key={signal.key} signal={signal} result={result} />
          ))}
        </ul>
      </section>

      <Suggestions result={result} />
      <Diagnostics result={result} />
    </div>
  );
}
