/**
 * The "Not another question bank." statement on the landing page: its four
 * verbs and the line each one shows below the pills.
 *
 * Kept free of React so the tests can check every line word for word.
 */

export interface StatementVerb {
  /** Shown in capitals on the pill. */
  id: string;
  /** The line shown below the pills while this verb is selected. */
  line: string;
}

export const STATEMENT_VERBS: readonly StatementVerb[] = [
  { id: "LISTENS", line: "Answer by text, voice or video. It reads every word." },
  { id: "REASONS", line: "It checks what’s correct, what’s missing and how deep you went." },
  { id: "ADAPTS", line: "Strong answer? It goes deeper. Stuck? It changes the topic." },
  { id: "EVALUATES", line: "Every score links back to something you actually said." },
];

export const DEFAULT_VERB = "LISTENS";

/** The selected verb, falling back to the first rather than breaking. */
export function statementVerb(id: string): StatementVerb {
  return STATEMENT_VERBS.find((verb) => verb.id === id) ?? STATEMENT_VERBS[0];
}

/** What the live region says when a verb is pressed: "Listens. Answer by …" */
export function announcement(id: string): string {
  const verb = statementVerb(id);
  const name = verb.id.charAt(0) + verb.id.slice(1).toLowerCase();
  return `${name}. ${verb.line}`;
}
