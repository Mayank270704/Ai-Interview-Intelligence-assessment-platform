/*
 * The sample interview, as built by backend/app/services/sample_interview.py.
 * That script runs the real pipeline (evaluation, knowledge state, claim checks,
 * scoring and the template summary) on scripted questions and answers, without
 * calling a model. A backend test fails if this file no longer matches it.
 */

import type { FinalAssessment, InterviewStateResponse } from "@/services/api/types";
import type { TurnWithFeedback } from "@/services/interview/feedback";

import fixture from "./sample-interview.json";

export interface SampleInterview {
  fictional: true;
  candidate: { name: string; headline: string; claims: string[] };
  interview: InterviewStateResponse & { turns: TurnWithFeedback[] };
  assessment: FinalAssessment;
}

export const SAMPLE = fixture as unknown as SampleInterview;
