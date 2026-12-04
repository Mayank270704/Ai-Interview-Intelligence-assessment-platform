import Link from "next/link";

/*
 * The resume-to-report journey. Numbering is earned here: the steps really are
 * a sequence. Phones get a one-line summary instead of a squeezed rail.
 */

export interface FlowStep {
  key: string;
  label: string;
  /** Present only when the step can be revisited with the IDs in hand. */
  href?: string;
  /** Optional steps are never shown as done just because they came earlier. */
  optional?: boolean;
  /** Overrides the done state derived from position. */
  complete?: boolean;
}

type StepState = "done" | "current" | "upcoming";

function stateFor(step: FlowStep, index: number, currentIndex: number): StepState {
  if (index === currentIndex) {
    return "current";
  }
  if (step.complete !== undefined) {
    return step.complete ? "done" : "upcoming";
  }
  return index < currentIndex && !step.optional ? "done" : "upcoming";
}

export function FlowSteps({ steps, current }: { steps: readonly FlowStep[]; current: string }) {
  const currentIndex = Math.max(
    0,
    steps.findIndex((step) => step.key === current)
  );
  const currentStep = steps[currentIndex];

  return (
    <nav aria-label="Interview progress">
      <ol className="flow-steps">
        {steps.map((step, index) => {
          const state = stateFor(step, index, currentIndex);
          const content = (
            <>
              <span>
                {step.label}
                {step.optional && <span className="flow-steps__optional"> (optional)</span>}
                {state === "done" && <span className="visually-hidden"> (completed)</span>}
              </span>
            </>
          );
          return (
            <li className="flow-steps__item" data-state={state} key={step.key}>
              {step.href && state !== "current" ? (
                <Link className="flow-steps__link" href={step.href}>
                  {content}
                </Link>
              ) : (
                <span className="flow-steps__link" aria-current={state === "current" ? "step" : undefined}>
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="flow-steps__compact">
        Step {currentIndex + 1} of {steps.length}: <strong>{currentStep?.label}</strong>
      </p>
    </nav>
  );
}
