"""Final interview assessment generation.

Scores are always computed deterministically (see scorer.py) from the interview's
accumulated evaluation evidence. The LLM is used only to phrase strengths, weaknesses,
and a concise summary from that same evidence -- it never invents scores, and a
deterministic fallback produces the same fields if the LLM call fails, times out, or
returns nothing usable, so the feature never depends on an LLM response to function.

Both paths describe each concept by its latest state: a concept a later answer got
right is never a weakness, and one that was wrong before that is described as
"recovered after a follow-up".

Everything the candidate reads is a plain sentence: the evidence handed to the LLM is
written as sentences, and any returned line that still carries an internal field
("status=uncertain", "confidence: low") is dropped (see plain_text.py). Only resume
claims a question asked about directly appear; a claim that only came up in an answer
is "Not tested" and is never a strength or an area to improve.
"""

from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor

from pydantic import BaseModel, Field

from app.ai.assessment.plain_text import has_internal_fields, plain_items, readable_concept
from app.ai.assessment.scorer import ScoredDimensions, is_supported_after_correction, score_interview
from app.ai.knowledge_intelligence.concepts import concept_key
from app.ai.knowledge_intelligence.knowledge_state import KnowledgeStateTracker
from app.ai.llm.client import LLMClient
from app.ai.llm.untrusted import UNTRUSTED_DATA_RULE, untrusted
from app.schemas.assessment import FinalAssessment
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.knowledge_state import CandidateKnowledgeState, ClaimVerification, ConceptState

logger = logging.getLogger(__name__)

_MAX_LIST_ITEMS = 5
# The summary call is phrasing only; past this the template summary is used instead.
NARRATIVE_TIMEOUT_SECONDS = 25.0
NO_UNRESOLVED_WEAKNESSES = "No unresolved weaknesses were found."
RECOVERED_PHRASE = "recovered after a follow-up"


class _AssessmentNarrative(BaseModel):
    """Structured LLM output: phrasing only, no scores and no reasoning trace."""

    strengths: list[str] = Field(default_factory=list)
    weaknesses: list[str] = Field(default_factory=list)
    summary: str = ""


def _is_resolved(concept: ConceptState) -> bool:
    """Demonstrated in its latest state: never a weakness, whatever came before."""
    return concept.demonstrated and not concept.incorrect


_EVIDENCE_STRENGTH = {"high": "strong", "medium": "moderate", "low": "limited"}


def _concept_sentence(concept: ConceptState) -> str:
    """The latest state of one concept, as a plain sentence."""
    name = readable_concept(concept.concept)
    strength = _EVIDENCE_STRENGTH.get(concept.confidence, "limited")
    if concept.incorrect:
        state = "the latest answer about it was incorrect"
    elif concept.recovered:
        state = f"{RECOVERED_PHRASE}: an earlier answer was wrong and a later answer got it right"
    elif concept.demonstrated:
        state = "the candidate demonstrated it"
    elif concept.missing:
        state = "the candidate did not demonstrate it"
    else:
        state = "it came up, but the answers neither showed nor missed it clearly"
    return f"- {name}: {state}; the evidence is {strength}."


def _claim_sentence(claim: ClaimVerification) -> str:
    """The outcome of one directly asked resume claim, as a plain sentence."""
    if is_supported_after_correction(claim):
        state = "an earlier answer contradicted it, and a later answer supported it"
    elif claim.status == "supported":
        state = "the candidate's answers supported it"
    elif claim.status == "unsupported":
        state = "the candidate's answers did not support it"
    else:
        state = "the answers neither supported nor contradicted it"
    return f'- "{claim.claim_text}": {state}.'


def tested_claims(knowledge_state: CandidateKnowledgeState | None) -> list[ClaimVerification]:
    """The resume claims a question asked about directly."""
    return [claim for claim in (knowledge_state.claim_verifications if knowledge_state else []) if claim.tested]


def _mentions(text: str, concept: str) -> bool:
    """Whether the text names the concept as whole words, ignoring case and punctuation."""
    key = concept_key(concept)
    return bool(key) and f" {key} " in f" {concept_key(text)} "


def _recovered_line(concept: ConceptState) -> str:
    return f"{readable_concept(concept.concept)}: {RECOVERED_PHRASE}."


class FinalAssessmentGenerator:
    """Aggregate a completed interview's evidence into a persisted final assessment."""

    def __init__(self, narrative_timeout_seconds: float = NARRATIVE_TIMEOUT_SECONDS):
        """Initialize the generator with the configured LLM client."""
        self.llm_client = LLMClient()
        self.narrative_timeout_seconds = narrative_timeout_seconds

    def generate(
        self,
        interview_id: str,
        objective: str,
        evaluations: list[AnswerEvaluation],
        knowledge_state: CandidateKnowledgeState | None,
    ) -> FinalAssessment:
        """Build the final assessment for one completed interview's answered turns."""
        if not evaluations:
            raise ValueError("At least one answered turn is required to score an interview.")

        dimensions = score_interview(evaluations, knowledge_state)
        strengths, weaknesses, summary = self._narrative(objective, dimensions, knowledge_state)

        return FinalAssessment(
            interview_id=interview_id,
            overall_score=dimensions.overall_score,
            technical_knowledge=dimensions.technical_knowledge,
            knowledge_depth=dimensions.knowledge_depth,
            problem_solving=dimensions.problem_solving,
            communication=dimensions.communication,
            resume_claim_accuracy=dimensions.resume_claim_accuracy,
            strengths=strengths,
            weaknesses=weaknesses,
            summary=summary,
            turns_assessed=len(evaluations),
        )

    def _narrative(
        self,
        objective: str,
        dimensions: ScoredDimensions,
        knowledge_state: CandidateKnowledgeState | None,
    ) -> tuple[list[str], list[str], str]:
        """Synthesize strengths/weaknesses/summary via the LLM, or fall back deterministically."""
        concepts = knowledge_state.concept_states if knowledge_state else []
        try:
            prompt = self._build_prompt(objective, dimensions, knowledge_state)
        except Exception:
            prompt = None
        narrative = self._request_narrative(prompt) if prompt else None
        if narrative is not None:
            strengths = plain_items(narrative.strengths)
            summary = narrative.summary.strip()
            if strengths and summary and not has_internal_fields(summary):
                return (
                    self._with_recoveries(strengths, concepts),
                    self._unresolved_weaknesses(
                        plain_items(narrative.weaknesses), concepts, self._untested_claim_texts(knowledge_state)
                    ),
                    summary,
                )
        return self._deterministic_narrative(objective, dimensions, knowledge_state)

    @staticmethod
    def _untested_claim_texts(knowledge_state: CandidateKnowledgeState | None) -> list[str]:
        """Resume claims that only came up in answers: never an area to improve."""
        tested = {claim.identity for claim in tested_claims(knowledge_state)}
        return [
            claim.claim_text
            for claim in (knowledge_state.claim_verifications if knowledge_state else [])
            if not claim.tested and claim.identity not in tested
        ]

    def _request_narrative(self, prompt: str) -> _AssessmentNarrative | None:
        """Ask the LLM for the narrative, giving up after narrative_timeout_seconds.

        A call that overruns is abandoned, not cancelled: its result is discarded when
        it eventually returns, bounded by the provider's own HTTP timeout.
        """
        executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="assessment-narrative")
        try:
            future = executor.submit(self.llm_client.generate_structured, prompt, _AssessmentNarrative)
            return future.result(timeout=self.narrative_timeout_seconds)
        except TimeoutError:
            logger.warning(
                "Assessment summary call exceeded %.0f seconds; using the template summary.",
                self.narrative_timeout_seconds,
            )
        except Exception as exc:
            logger.warning("Assessment summary call failed (%s); using the template summary.", type(exc).__name__)
        finally:
            executor.shutdown(wait=False, cancel_futures=True)
        return None

    @staticmethod
    def _with_recoveries(strengths: list[str], concepts: list[ConceptState]) -> list[str]:
        """Add a "recovered after a follow-up" line for each recovered concept not yet named.

        A recovered concept that a strength already mentions is not repeated, and the list
        keeps each strength once, within the list limit.
        """
        strengths = list(dict.fromkeys(strengths))
        recovered = [
            concept
            for concept in concepts
            if concept.recovered
            and not concept.incorrect
            and not any(_mentions(item, concept.concept) for item in strengths)
        ]
        lines = [_recovered_line(concept) for concept in recovered][:_MAX_LIST_ITEMS]
        return strengths[: _MAX_LIST_ITEMS - len(lines)] + lines

    @staticmethod
    def _unresolved_weaknesses(
        weaknesses: list[str],
        concepts: list[ConceptState],
        untested_claims: list[str] | None = None,
    ) -> list[str]:
        """Drop any weakness about a concept a later answer got right, or about an untested claim.

        A weakness that names a resolved concept is kept only when it also names a concept
        that still needs follow-up. A claim nobody asked about directly is never a weakness.
        When nothing is left, the list says so rather than staying empty or inventing a
        weakness.
        """
        resolved = [concept.concept for concept in concepts if _is_resolved(concept)]
        unresolved = [concept.concept for concept in concepts if KnowledgeStateTracker.needs_follow_up(concept)]
        kept = [
            item.strip()
            for item in weaknesses
            if item.strip()
            and (
                not any(_mentions(item, name) for name in resolved)
                or any(_mentions(item, name) for name in unresolved)
            )
            and not any(_mentions(item, claim) for claim in untested_claims or [])
        ]
        return kept[:_MAX_LIST_ITEMS] or [NO_UNRESOLVED_WEAKNESSES]

    @staticmethod
    def _build_prompt(
        objective: str,
        dimensions: ScoredDimensions,
        knowledge_state: CandidateKnowledgeState | None,
    ) -> str:
        concept_lines = [
            _concept_sentence(c) for c in (knowledge_state.concept_states if knowledge_state else [])
        ]
        claim_lines = [_claim_sentence(c) for c in tested_claims(knowledge_state)]

        concepts = chr(10).join(concept_lines) if concept_lines else "No concept evidence recorded."
        claims = chr(10).join(claim_lines) if claim_lines else "No resume claim was asked about directly."

        return f"""You are summarizing a completed technical interview.

{UNTRUSTED_DATA_RULE}

The interview's objective:
{untrusted("interview objective typed by the candidate", objective)}

The numeric scores below have already been calculated from the evidence and are final.
Your only task is to phrase strengths, weaknesses, and a summary from this same evidence.

=== SCORES (already final, do not change or restate reasoning about them) ===
Overall: {dimensions.overall_score}/100
Technical knowledge: {dimensions.technical_knowledge}/100
Knowledge depth: {dimensions.knowledge_depth}/100
Problem solving: {dimensions.problem_solving}/100
Communication: {dimensions.communication}/100
Resume claim accuracy: {f"{dimensions.resume_claim_accuracy}/100" if dimensions.resume_claim_accuracy is not None else "not scored (no resume claim was asked about directly)"}

=== CONCEPT EVIDENCE (the latest state of each concept) ===
{untrusted("concepts and evidence from the candidate's answers", concepts)}

=== RESUME CLAIMS ASKED ABOUT DIRECTLY ===
{untrusted("resume claims and the candidate's answers about them", claims)}

=== YOUR TASK ===
1. List 2-5 concrete strengths supported by the evidence above.
2. List the weaknesses that are still unresolved: only concepts whose latest answer was
   incorrect or that the candidate did not demonstrate, and the resume claims above that
   the answers did not support. If there are none, return an empty list.
3. Write a concise 2-4 sentence evidence-based summary of the candidate's performance.

Write every item as a plain sentence a candidate can read. Never write field names,
labels such as "status" or "confidence", "name=value" pairs, or words joined with
underscores.

Do NOT:
- List a concept as a weakness when the candidate demonstrated it or it was
  "{RECOVERED_PHRASE}". Describe a recovered concept as "{RECOVERED_PHRASE}".
- Mention any resume claim that is not listed above: it was never asked about directly.
- Say or imply that "all" of the candidate's resume claims were checked: only the claims
  listed above were asked about.
- Invent strengths, weaknesses, or claims not supported by the evidence above.
- Describe your own reasoning process or how you reached these conclusions.
- Repeat the raw numeric scores as your summary; write about what the candidate showed.

Return valid JSON matching the required schema."""

    @staticmethod
    def _deterministic_narrative(
        objective: str,
        dimensions: ScoredDimensions,
        knowledge_state: CandidateKnowledgeState | None,
    ) -> tuple[list[str], list[str], str]:
        """Build strengths/weaknesses/summary directly from evidence, without any LLM call."""
        concept_states = knowledge_state.concept_states if knowledge_state else []
        steady = [concept for concept in concept_states if _is_resolved(concept) and not concept.recovered]
        recovered = [concept for concept in concept_states if concept.recovered and not concept.incorrect]

        strengths = [
            f"Demonstrated {readable_concept(concept.concept)} with strong evidence."
            for concept in steady
            if concept.confidence == "high"
        ]
        if not strengths:
            strengths = [f"Demonstrated {readable_concept(concept.concept)}." for concept in steady]
        strengths = FinalAssessmentGenerator._with_recoveries(strengths[:_MAX_LIST_ITEMS], recovered)
        if not strengths:
            strengths = ["No clear strengths were established from the available evidence."]

        not_demonstrated = [
            f"{readable_concept(concept.concept)} was not demonstrated."
            for concept in concept_states
            if concept.missing and not concept.demonstrated and not concept.incorrect
        ]
        incorrect = [
            f"{readable_concept(concept.concept)} showed an incorrect or misunderstood explanation."
            for concept in concept_states
            if concept.incorrect
        ]
        weaknesses = (not_demonstrated + incorrect)[:_MAX_LIST_ITEMS] or [NO_UNRESOLVED_WEAKNESSES]

        claim_sentence = ""
        if dimensions.resume_claim_accuracy is not None:
            claim_sentence = (
                f" Resume claim accuracy scored {dimensions.resume_claim_accuracy}/100 on the claims asked about directly."
            )
        recovery_sentence = ""
        if recovered:
            names = ", ".join(readable_concept(concept.concept) for concept in recovered[:3])
            recovery_sentence = f" {names} {'was' if len(recovered) == 1 else 'were'} {RECOVERED_PHRASE}."

        summary = (
            f"Across the interview on {objective}, the candidate scored {dimensions.overall_score}/100 "
            f"overall, with technical knowledge at {dimensions.technical_knowledge}/100, knowledge depth "
            f"at {dimensions.knowledge_depth}/100, problem solving at {dimensions.problem_solving}/100, "
            f"and communication at {dimensions.communication}/100.{claim_sentence}{recovery_sentence}"
        )

        return strengths, weaknesses, summary
