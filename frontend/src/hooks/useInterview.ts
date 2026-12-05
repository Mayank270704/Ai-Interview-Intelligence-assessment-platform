"use client";

import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/services/api/client";
import type { CandidateKnowledgeState, GeneratedQuestion, QuestionDifficulty } from "@/services/api/types";
import { getInterview, submitAnswer } from "@/services/interview";

export type InterviewStatus = "loading" | "ready" | "submitting" | "error" | "not_found";

interface InterviewSessionState {
  status: InterviewStatus;
  /** The interview's objective, as stored when it was started. */
  objective: string | null;
  question: GeneratedQuestion | null;
  turnId: string | null;
  turnNumber: number;
  difficulty: QuestionDifficulty | null;
  knowledgeState: CandidateKnowledgeState | null;
  completed: boolean;
  errorMessage: string | null;
  /** HTTP status of the last failure (0 = network), so callers can choose a recovery. */
  errorStatus: number | null;
}

const initialState: InterviewSessionState = {
  status: "loading",
  objective: null,
  question: null,
  turnId: null,
  turnNumber: 0,
  difficulty: null,
  knowledgeState: null,
  completed: false,
  errorMessage: null,
  errorStatus: null,
};

export function useInterview(interviewId: string | null) {
  const [state, setState] = useState<InterviewSessionState>(initialState);

  const load = useCallback(async () => {
    if (!interviewId) {
      return;
    }
    setState((previous) => ({ ...previous, status: "loading", errorMessage: null, errorStatus: null }));
    try {
      const interview = await getInterview(interviewId);
      const pendingTurn = [...interview.turns].reverse().find((turn) => turn.answer === null);
      setState({
        status: "ready",
        objective: interview.objective,
        question: interview.current_question,
        turnId: pendingTurn?.id ?? null,
        turnNumber: interview.turns.length,
        difficulty: interview.difficulty,
        knowledgeState: interview.knowledge_state,
        completed: interview.status === "completed",
        errorMessage: null,
        errorStatus: null,
      });
    } catch (error) {
      const isNotFound = error instanceof ApiError && error.status === 404;
      setState({
        ...initialState,
        status: isNotFound ? "not_found" : "error",
        errorMessage: error instanceof Error ? error.message : "Something went wrong.",
        errorStatus: error instanceof ApiError ? error.status : null,
      });
    }
  }, [interviewId]);

  useEffect(() => {
    load();
  }, [load]);

  const answer = useCallback(
    async (answerText: string): Promise<boolean> => {
      if (!interviewId || state.status === "submitting") {
        return false;
      }
      if (!state.turnId) {
        // No question is waiting for an answer, so nothing can be submitted.
        // Report it the way the backend reports the same condition (409 "Interview
        // has no pending turn") instead of returning false silently, so the page
        // can offer a reload.
        setState((previous) => ({
          ...previous,
          status: "error",
          errorMessage: "Interview has no pending turn",
          errorStatus: 409,
        }));
        return false;
      }
      setState((previous) => ({ ...previous, status: "submitting", errorMessage: null, errorStatus: null }));
      try {
        const result = await submitAnswer(interviewId, state.turnId, answerText);
        setState((previous) => ({
          status: "ready",
          objective: previous.objective,
          question: result.next_question,
          turnId: result.next_turn_id,
          turnNumber: result.answered_turn.turn_number + 1,
          difficulty: result.difficulty,
          knowledgeState: result.knowledge_state,
          completed: previous.completed,
          errorMessage: null,
          errorStatus: null,
        }));
        return true;
      } catch (error) {
        setState((previous) => ({
          ...previous,
          status: "error",
          errorMessage: error instanceof Error ? error.message : "Something went wrong.",
          errorStatus: error instanceof ApiError ? error.status : null,
        }));
        return false;
      }
    },
    [interviewId, state.turnId, state.status]
  );

  return { ...state, submitAnswer: answer, retry: load };
}
