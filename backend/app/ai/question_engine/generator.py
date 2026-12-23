"""Question generation from an interview decision."""

from __future__ import annotations

import logging
import re
from typing import Any

from app.ai.llm.client import LLMClient
from app.ai.llm.untrusted import UNTRUSTED_DATA_RULE, untrusted
from app.ai.question_engine.experience import (
    JUNIOR_MAX_YEARS,
    estimate_experience_years,
    experience_level_note,
)
from app.core.exceptions import UsageRefusal
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.interview_decision import InterviewDecision
from app.schemas.knowledge import RetrievedKnowledge
from app.schemas.knowledge_state import CandidateKnowledgeState
from app.schemas.question import GeneratedQuestion, QuestionDifficulty
from app.schemas.resume import CandidateProfile

logger = logging.getLogger(__name__)

# Topics beyond what an early-career candidate can be expected to have built. A term
# that appears in the candidate's own resume is allowed: it is their work.
_BEYOND_EARLY_CAREER = re.compile(
    r"\b(billions?|trillions?|hundreds of millions|tens of millions|millions of"
    r"|petabytes?|terabytes?|planet[- ]scale|internet[- ]scale|web[- ]scale|hyperscale"
    r"|massive scale|at scale|shard(?:s|ed|ing)?|quantiz\w*|multi[- ]region|globally distributed"
    r"|distributed clusters?|consensus protocols?|paxos|raft)\b",
    re.IGNORECASE,
)

EARLY_CAREER_SCOPE = """=== SCOPE FOR AN EARLY-CAREER CANDIDATE ===
This candidate has 0-2 years of work experience or is a student. Limit what the question
asks about, not only how hard it is:
- Ask about what they built and how it works, why they made a choice, the basic trade-offs
  they would have met, and small-scale next steps (testing it, handling more users or data
  than their project had, improving one part).
- Do not ask about billion-scale or internet-scale systems, distributed clusters, sharding,
  vector quantization or compression at scale, research-level techniques, or production
  operations their resume does not describe.
- If the target concept is advanced, ask about its basic idea as it applies to their own
  project."""


def beyond_early_career(question: str, candidate_context: str) -> list[str]:
    """Advanced topics the question raises that the candidate's resume never mentions."""
    context = candidate_context.lower()
    found = [match.group(0) for match in _BEYOND_EARLY_CAREER.finditer(question)]
    return list(dict.fromkeys(term for term in found if term.lower() not in context))


def is_early_career(candidate_profile: CandidateProfile | None) -> bool:
    """0-2 years of work on the resume, including none at all."""
    years = estimate_experience_years(candidate_profile)
    return years is not None and years <= JUNIOR_MAX_YEARS


class QuestionGenerator:
    """Convert an InterviewDecision into a natural-language interview question."""

    def __init__(self):
        """Initialize the question generator with the configured LLM client."""
        self.llm_client = LLMClient()

    @staticmethod
    def _resolve_target_concept(decision: InterviewDecision) -> str:
        """Read the concept the decision points at, without re-deciding it."""
        if (
            decision.action in {"CHANGE_TOPIC", "EXPLORE_RELATED_CONCEPT"}
            and decision.next_topic
        ):
            return decision.next_topic.strip()
        return decision.target_concept.strip()

    @staticmethod
    def _build_candidate_context(candidate_profile: CandidateProfile | None) -> str:
        """Summarize only the resume facts available for grounding the question."""
        if candidate_profile is None:
            return "No candidate profile available."

        parts: list[str] = []

        level = experience_level_note(estimate_experience_years(candidate_profile))
        if level:
            parts.append(f"{level} Pitch the question at this level.")

        if candidate_profile.professional_summary:
            parts.append(
                f"Professional summary: {candidate_profile.professional_summary}"
            )

        skills = [skill.name for skill in candidate_profile.skills[:10]]
        if skills:
            parts.append(f"Skills: {', '.join(skills)}")

        technologies = [tech.name for tech in candidate_profile.technologies[:10]]
        if technologies:
            parts.append(f"Technologies: {', '.join(technologies)}")

        for project in candidate_profile.projects[:5]:
            details = [f"Project: {project.name}"]
            if project.role:
                details.append(f"role: {project.role}")
            if project.technologies:
                details.append(f"technologies: {', '.join(project.technologies)}")
            if project.description:
                details.append(f"description: {project.description}")
            parts.append(" | ".join(details))

        for experience in candidate_profile.experience[:5]:
            details = [f"Experience: {experience.position} at {experience.company}"]
            if experience.description:
                details.append(f"description: {experience.description}")
            parts.append(" | ".join(details))

        for claim in candidate_profile.claims[:8]:
            details = [
                f"Resume claim: {claim.claim_text}",
                f"category: {claim.category}",
            ]
            if claim.context:
                details.append(f"context: {claim.context}")
            details.append(f"resume evidence: {claim.resume_evidence}")
            parts.append(" | ".join(details))

        return "\n".join(parts) if parts else "No candidate profile data available."

    @staticmethod
    def _build_evaluation_context(answer_evaluation: AnswerEvaluation | None) -> str:
        """Summarize the evaluation evidence the question should build on."""
        if answer_evaluation is None:
            return "No evaluation of a previous answer is available."

        gaps = answer_evaluation.gaps[:5]
        strengths = answer_evaluation.strengths[:5]
        unsupported = answer_evaluation.unsupported_claims[:5]

        return "\n".join(
            [
                f"Technical correctness: {answer_evaluation.technical_correctness}",
                f"Conceptual understanding: {answer_evaluation.conceptual_understanding}",
                f"Completeness: {answer_evaluation.completeness}",
                f"Technical depth: {answer_evaluation.technical_depth}",
                f"Assessment confidence: {answer_evaluation.confidence}",
                f"Gaps: {', '.join(gaps) if gaps else 'None recorded'}",
                f"Strengths: {', '.join(strengths) if strengths else 'None recorded'}",
                f"Unsupported claims: {', '.join(unsupported) if unsupported else 'None recorded'}",
            ]
        )

    @staticmethod
    def _build_knowledge_state_context(
        knowledge_state: CandidateKnowledgeState | None,
    ) -> str:
        """Summarize the current knowledge estimate for the candidate."""
        if knowledge_state is None or not knowledge_state.concept_states:
            return "No concept-level knowledge evidence has been recorded yet."

        lines = [
            f"{entry.concept}: confidence={entry.confidence}, demonstrated={entry.demonstrated}, "
            f"missing={entry.missing}, incorrect={entry.incorrect}"
            for entry in knowledge_state.concept_states[:10]
        ]
        if knowledge_state.summary:
            lines.append(f"Summary: {knowledge_state.summary}")
        return "\n".join(lines)

    @staticmethod
    def _build_conversation_context(recent_turns: list[dict[str, Any]] | None) -> str:
        """Summarize the recent conversation so the question follows on naturally."""
        if not recent_turns:
            return "No previous conversation turns."

        lines: list[str] = []
        for turn in recent_turns[-3:]:
            lines.append(f"Q: {turn.get('question', '')}")
            lines.append(f"A: {turn.get('answer', '')}")
        return "\n".join(lines)

    @staticmethod
    def _build_retrieved_knowledge_context(
        retrieved_knowledge: list[RetrievedKnowledge] | None,
    ) -> str:
        """Format knowledge supplied by the caller; retrieval never happens here."""
        if not retrieved_knowledge:
            return "No retrieved knowledge was supplied."

        return "\n".join(
            f"[{item.source}] {item.title}: {item.content[:500]}"
            for item in retrieved_knowledge[:5]
        )

    @classmethod
    def _build_prompt(
        cls,
        decision: InterviewDecision,
        target_concept: str,
        difficulty: QuestionDifficulty,
        candidate_profile: CandidateProfile | None,
        answer_evaluation: AnswerEvaluation | None,
        knowledge_state: CandidateKnowledgeState | None,
        recent_turns: list[dict[str, Any]] | None,
        explored_concepts: list[str] | None,
        retrieved_knowledge: list[RetrievedKnowledge] | None,
        early_career: bool = False,
    ) -> str:
        """Build the prompt that turns the decision into a single interview question."""
        explored = ", ".join(explored_concepts[:15]) if explored_concepts else "None"
        evidence = decision.reasoning_evidence[:5]
        evidence_summary = "; ".join(evidence) if evidence else "None recorded"
        claim = decision.resume_claim_to_investigate or "None specified"

        return f"""You are an expert technical interviewer conducting a live interview.

A separate reasoning system has already decided what should happen next. Your only job is to
phrase ONE interview question that carries out that decision naturally.

{UNTRUSTED_DATA_RULE}

=== DECISION TO EXPRESS ===
Action: {decision.action}
Target concept: {untrusted("concept named from the resume or answers", target_concept)}
Reasoning behind the action: {untrusted("reasoning that may quote the resume or answers", decision.reasoning)}
Supporting evidence: {untrusted("evidence quoted from the resume or answers", evidence_summary)}
Resume claim to investigate: {untrusted("resume", claim)}
Required difficulty: {difficulty}

=== WHAT EACH ACTION MEANS ===
DEEPEN: Probe the mechanism, implementation detail, trade-off, edge case, or deeper reasoning.
CLARIFY: Resolve an ambiguity or request the specific missing detail.
CHALLENGE: Professionally challenge an incorrect or unsupported statement and investigate the reasoning behind it,
without revealing the correct answer: ask the candidate to re-examine, justify, or test their own statement.
INCREASE_DIFFICULTY: Move toward a more complex application, trade-off, architecture, or scenario.
DECREASE_DIFFICULTY: Move toward a more fundamental aspect of the concept to establish a foundation.
INVESTIGATE_CLAIM: Investigate the specific resume claim using the candidate's own resume evidence.
Ask about that one claim only: do not fold other resume claims into the same question.
EXPLORE_RELATED_CONCEPT: Move to a related or prerequisite concept.
CHANGE_TOPIC: Transition naturally to the new competency or concept.
CONCLUDE_TOPIC: Close out the topic with a final consolidating question.

The sections below are background for you alone. Never quote them, and never reveal in the
question what the evaluation found to be correct, incorrect, or missing.

=== CANDIDATE CONTEXT (resume) ===
{untrusted("resume", cls._build_candidate_context(candidate_profile))}

=== RECENT CONVERSATION ===
{untrusted("recent questions and the candidate's answers", cls._build_conversation_context(recent_turns))}

=== EVALUATION EVIDENCE ===
{untrusted("evaluation of the candidate's answer, which may quote it", cls._build_evaluation_context(answer_evaluation))}

=== KNOWLEDGE STATE ===
{untrusted("concepts from the candidate's answers", cls._build_knowledge_state_context(knowledge_state))}

=== RETRIEVED KNOWLEDGE CONTEXT ===
{cls._build_retrieved_knowledge_context(retrieved_knowledge)}

=== ALREADY EXPLORED CONCEPTS ===
{untrusted("concepts from the candidate's answers", explored)}
{chr(10) + EARLY_CAREER_SCOPE + chr(10) if early_career else ""}
=== RULES ===
- Ask exactly one question, phrased the way a human interviewer would speak it.
- The question must carry out the decided action on the target concept.
- Match the required difficulty: {difficulty}.
- Ground the question only in information present in the context above.
- Never invent candidate experience, projects, skills, technologies, or claims.
- If you reference the candidate's work, reference only what the resume context actually states.
- Do not re-ask what the recent conversation already answered, and do not revisit an already
  explored concept unless the decision explicitly targets it.
- Do not include an answer, hints, commentary, or several stacked questions.
- When challenging, never state, hint at, or confirm the correct answer, and never say which
  part of the candidate's answer was wrong or what it should have been. Instead ask them to
  walk through their reasoning, justify the statement, or apply it to a concrete scenario
  where it would matter, so they can find the problem themselves.
- Remain professional and respectful, especially when challenging the candidate.
- evaluation_focus must list the concepts or evidence the candidate's answer should be judged on,
  derived from the context above.

Return valid JSON matching the GeneratedQuestion schema.
"""

    def generate_question(
        self,
        decision: InterviewDecision,
        difficulty: QuestionDifficulty = "medium",
        candidate_profile: CandidateProfile | None = None,
        answer_evaluation: AnswerEvaluation | None = None,
        knowledge_state: CandidateKnowledgeState | None = None,
        recent_turns: list[dict[str, Any]] | None = None,
        explored_concepts: list[str] | None = None,
        retrieved_knowledge: list[RetrievedKnowledge] | None = None,
        early_career: bool | None = None,
    ) -> GeneratedQuestion:
        """Generate the interview question that expresses the given decision.

        For an early-career candidate (0-2 years, unless they chose hard; by default
        read from the resume) the question's content is kept to their level, and a
        draft that raises large-scale topics their resume never mentions is asked
        again once with that pointed out.
        """
        if early_career is None:
            early_career = is_early_career(candidate_profile)
        target_concept = self._resolve_target_concept(decision)
        if not target_concept:
            raise ValueError(
                "Cannot generate a question: the decision has no target concept."
            )

        if decision.action == "INVESTIGATE_CLAIM" and not (
            decision.resume_claim_to_investigate
            or (candidate_profile and candidate_profile.claims)
        ):
            raise ValueError(
                "Cannot generate a claim investigation question: no resume claim is available."
            )

        prompt = self._build_prompt(
            decision=decision,
            target_concept=target_concept,
            difficulty=difficulty,
            candidate_profile=candidate_profile,
            answer_evaluation=answer_evaluation,
            knowledge_state=knowledge_state,
            recent_turns=recent_turns,
            explored_concepts=explored_concepts,
            retrieved_knowledge=retrieved_knowledge,
            early_career=early_career,
        )

        generated = self._request(prompt)
        if early_career:
            beyond = beyond_early_career(generated.question, self._build_candidate_context(candidate_profile))
            if beyond:
                logger.info("Question went beyond an early-career level (%s); asking again.", ", ".join(beyond))
                generated = self._request(
                    prompt
                    + "\nYour previous draft asked about "
                    + ", ".join(beyond)
                    + ", which is beyond this candidate's level. Ask about their own project at a small scale instead.\n"
                )

        return generated.model_copy(
            update={
                "question": generated.question.strip(),
                "target_concept": target_concept,
                "difficulty": difficulty,
                "intent": decision.action,
                "resume_claim_id": decision.resume_claim_id if decision.action == "INVESTIGATE_CLAIM" else None,
            }
        )

    def _request(self, prompt: str) -> GeneratedQuestion:
        try:
            generated = self.llm_client.generate_structured(prompt, GeneratedQuestion)
        except UsageRefusal:
            raise
        except Exception as exc:
            raise ValueError(f"Failed to generate question: {exc}") from exc

        if not generated.question.strip():
            raise ValueError("Generated question is empty.")
        return generated
