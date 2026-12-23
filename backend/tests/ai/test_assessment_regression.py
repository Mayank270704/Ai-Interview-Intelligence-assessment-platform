"""Regression: a strong, vague, wrong, corrected, deep interview, scored end to end.

The answer analyses are fixed (standing in for mocked LLM output) and run through the
real evaluator, knowledge state, scorer, and assessment generator.

Before the latest-state changes the same five answers scored:
    technical 77, depth 62, problem solving 67, communication 87,
    resume claim accuracy 80, overall 75
and the report listed idempotency as a plain strength, with no trace of the wrong answer.
The wrong answer weighed 0.7 because it contained an error, and the contradicted claim
scored 80 once a later answer supported it.

After them the wrong answer weighs 1.0 (it was clearly judged incorrect, with evidence),
the corrected claim is capped at 65, and idempotency is "recovered after a follow-up".
"""

from unittest.mock import MagicMock

import pytest

from app.ai.assessment.generator import NO_UNRESOLVED_WEAKNESSES, FinalAssessmentGenerator
from app.ai.evaluation_engine.evaluator import AnswerEvaluator
from app.ai.knowledge_intelligence.knowledge_state import KnowledgeStateTracker
from app.schemas.answer import AnswerAnalysis, ConceptEvidence, ResumeClaimRelationship
from app.schemas.resume import Claim

CLAIM_TEXT = "Built a payments API that handles 1M requests per day"


def _claim(relationship: str) -> list[ResumeClaimRelationship]:
    return [ResumeClaimRelationship(claim_text=CLAIM_TEXT, relationship=relationship, evidence=f"{relationship}.")]


PATTERN = {
    "strong": AnswerAnalysis(
        technical_correctness="correct",
        demonstrated_concepts=["request timeouts", "retries with backoff"],
        reasoning_quality="strong",
        answer_relevance="high",
        technical_depth="moderate",
        completeness="complete",
        resume_claim_relationships=_claim("supports"),
        evidence=["Set a per-call deadline.", "Retried with jittered backoff.", "Capped total retry time."],
    ),
    "vague": AnswerAnalysis(
        technical_correctness="unknown",
        missing_concepts=["idempotency"],
        reasoning_quality="unclear",
        answer_relevance="medium",
        technical_depth="shallow",
        completeness="vague",
        evidence=["Said duplicates 'are handled somewhere'."],
    ),
    "wrong": AnswerAnalysis(
        technical_correctness="incorrect",
        incorrect_concepts=["idempotency"],
        reasoning_quality="weak",
        answer_relevance="high",
        technical_depth="shallow",
        completeness="partial",
        resume_claim_relationships=_claim("contradicts"),
        concept_evidence=[ConceptEvidence(concept="idempotency", evidence=["Said retrying a POST can never double-charge."])],
        evidence=["Said retrying a POST can never double-charge.", "No dedup key.", "Contradicted the payments claim."],
    ),
    "corrected": AnswerAnalysis(
        technical_correctness="correct",
        demonstrated_concepts=["Idempotency"],
        reasoning_quality="adequate",
        answer_relevance="high",
        technical_depth="moderate",
        completeness="complete",
        resume_claim_relationships=_claim("supports"),
        concept_evidence=[ConceptEvidence(concept="Idempotency", evidence=["Described idempotency keys per payment."])],
        evidence=["Described idempotency keys per payment.", "Stored key with the result.", "Returned the stored result."],
    ),
    "deep": AnswerAnalysis(
        technical_correctness="correct",
        demonstrated_concepts=["idempotency", "request timeouts"],
        reasoning_quality="strong",
        answer_relevance="high",
        technical_depth="deep",
        completeness="complete",
        evidence=["Key expiry trade-off.", "Timeout vs. retry interplay.", "Exactly-once caveats.", "Load test numbers."],
    ),
}


def _run(narrative_side_effect=None, narrative=None):
    evaluator, tracker = AnswerEvaluator(), KnowledgeStateTracker()
    claims = [Claim(claim_text=CLAIM_TEXT, category="quantitative", resume_evidence=CLAIM_TEXT)]
    state, evaluations = None, []
    for analysis in PATTERN.values():
        evaluation = evaluator.evaluate_answer("Q", "A", analysis)
        evaluations.append(evaluation)
        # The answers that discuss the claim are the ones whose question asked about it.
        asked = claims[0].identity if analysis.resume_claim_relationships else None
        state = tracker.update_from_answer(
            "Q", "A", analysis, evaluation, current_state=state, resume_claims=claims, asked_claim_id=asked
        )

    generator = FinalAssessmentGenerator()
    generator.llm_client = MagicMock()
    if narrative_side_effect is not None:
        generator.llm_client.generate_structured.side_effect = narrative_side_effect
    else:
        generator.llm_client.generate_structured.return_value = narrative
    return evaluations, state, generator.generate("interview-1", "API reliability", evaluations, state)


def test_answer_weights_follow_how_clearly_each_answer_was_judged():
    evaluations, _, _ = _run(RuntimeError("Gemini unavailable"))

    assert [evaluation.confidence for evaluation in evaluations] == ["high", "medium", "high", "high", "high"]


def test_scores_for_the_pattern():
    _, _, assessment = _run(RuntimeError("Gemini unavailable"))

    assert {
        "technical_knowledge": assessment.technical_knowledge,
        "knowledge_depth": assessment.knowledge_depth,
        "problem_solving": assessment.problem_solving,
        "communication": assessment.communication,
        "resume_claim_accuracy": assessment.resume_claim_accuracy,
        "overall_score": assessment.overall_score,
    } == {
        "technical_knowledge": 73,
        "knowledge_depth": 60,
        "problem_solving": 65,
        "communication": 86,
        "resume_claim_accuracy": 65,
        "overall_score": 70,
    }


def test_the_corrected_concept_is_one_recovered_entry_with_its_history():
    _, state, _ = _run(RuntimeError("Gemini unavailable"))

    by_name = {concept.concept: concept for concept in state.concept_states}
    assert set(by_name) == {"request timeouts", "retries with backoff", "idempotency"}
    idempotency = by_name["idempotency"]
    assert (idempotency.demonstrated, idempotency.incorrect, idempotency.missing, idempotency.recovered) == (
        True,
        False,
        False,
        True,
    )
    assert "Said retrying a POST can never double-charge." in idempotency.evidence
    assert "Needs follow-up" not in state.summary
    assert "Recovered after a follow-up: idempotency." in state.summary


def test_the_claim_is_supported_after_correction():
    _, state, _ = _run(RuntimeError("Gemini unavailable"))

    (claim,) = state.claim_verifications
    assert claim.status == "supported"
    assert claim.contradicted is True


def test_the_template_report_describes_the_recovery_and_finds_no_unresolved_weakness():
    _, _, assessment = _run(RuntimeError("Gemini unavailable"))

    assert assessment.weaknesses == [NO_UNRESOLVED_WEAKNESSES]
    assert "idempotency: recovered after a follow-up." in assessment.strengths
    assert "idempotency was recovered after a follow-up." in assessment.summary


@pytest.mark.parametrize("weakness", ["Idempotency was misunderstood.", "Shaky on IDEMPOTENCY under retries."])
def test_a_model_written_weakness_about_the_recovered_concept_is_dropped(weakness):
    narrative = MagicMock(strengths=["Strong on timeouts."], weaknesses=[weakness], summary="A solid interview.")

    _, _, assessment = _run(narrative=narrative)

    assert assessment.weaknesses == [NO_UNRESOLVED_WEAKNESSES]
    assert assessment.strengths == ["Strong on timeouts.", "idempotency: recovered after a follow-up."]
    assert assessment.summary == "A solid interview."
