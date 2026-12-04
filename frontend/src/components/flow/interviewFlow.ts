import type { FlowStep } from "@/components/ui/FlowSteps";

/**
 * The resume-to-report journey, with links only where the IDs needed to
 * revisit a step are actually in hand. Query parameter names match what each
 * page already reads (resumeId, candidateId, interviewId).
 */

export type FlowStepKey = "resume" | "analysis" | "setup" | "interview" | "report";

interface FlowContext {
  resumeId?: string | null;
  candidateId?: string | null;
  /** Analysis is optional; mark it done only when it actually ran. */
  analysisDone?: boolean;
}

export function setupHref(resumeId: string, candidateId?: string | null): string {
  const params = new URLSearchParams({ resumeId });
  if (candidateId) {
    params.set("candidateId", candidateId);
  }
  return `/interview/setup?${params.toString()}`;
}

export function analysisHref(resumeId: string): string {
  return `/resume/analysis?${new URLSearchParams({ resumeId }).toString()}`;
}

/** The upload page with IDs shows that resume's profile again (same visit) or explains why it can't. */
export function profileHref(resumeId: string, candidateId?: string | null): string {
  const params = new URLSearchParams({ resumeId });
  if (candidateId) {
    params.set("candidateId", candidateId);
  }
  return `/resume/upload?${params.toString()}`;
}

export function interviewFlowSteps({ resumeId, candidateId, analysisDone }: FlowContext = {}): FlowStep[] {
  return [
    {
      key: "resume",
      label: "Resume",
      href: resumeId ? profileHref(resumeId, candidateId) : "/resume/upload",
      complete: Boolean(resumeId),
    },
    {
      key: "analysis",
      label: "ATS analysis",
      optional: true,
      complete: analysisDone,
      href: resumeId ? analysisHref(resumeId) : undefined,
    },
    { key: "setup", label: "Set up interview", href: resumeId ? setupHref(resumeId, candidateId) : undefined },
    { key: "interview", label: "Interview" },
    { key: "report", label: "Report" },
  ];
}
