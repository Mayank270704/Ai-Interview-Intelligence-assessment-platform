"""Evidence weighting, corrected resume claims, latest-state narratives, and challenges.

Every LLM call is mocked.
"""

import threading
import time
from unittest.mock import MagicMock

import pytest

from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
from app.ai.assessment.generator import NO_UNRESOLVED_WEAKNESSES, FinalAssessmentGenerator
from app.ai.assessment.scorer import CORRECTED_CLAIM_CAP, score_interview
from app.ai.evaluation_engine.evaluator import AnswerEvaluator
from app.ai.knowledge_intelligence.claims import NOT_VERIFIED
from app.ai.knowledge_intelligence.knowledge_state import KnowledgeStateTracker
from app.ai.question_engine.generator import QuestionGenerator
from app.schemas.answer import AnswerAnalysis, ConceptEvidence, ResumeClaimRelationship
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.interview_decision import InterviewDecision
from app.schemas.knowledge_state import CandidateKnowledgeState, ClaimVerification, ConceptState
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import Claim

CLAIM_TEXT = "Built a payments API that handles 1M requests per day"


def _analysis(**overrides) -> AnswerAnalysis:
    fields = {
        "technical_correctness": "correct",
        "reasoning_quality": "adequate",
        "answer_relevance": "high",
        "technical_depth": "moderate",
        "completeness": "complete",
    }
    fields.update(overrides)
    return AnswerAnalysis(**fields)


def _weight(**overrides) -> str:
    return AnswerEvaluator().evaluate_answer("Q", "A", _analysis(**overrides)).confidence


# --- Evidence weight (item 6, change B) ------------------------------------------------


def test_a_clearly_incorrect_answer_with_one_piece_of_evidence_gets_full_weight():
    assert _weight(technical_correctness="incorrect", incorrect_concepts=["idempotency"], evidence=["e1"]) == "high"


def test_an_error_no_longer_lowers_the_weight_of_a_well_evidenced_answer():
    assert _weight(
        technical_correctness="partially_correct",
        demonstrated_concepts=["retries"],
        incorrect_concepts=["idempotency"],
        evidence=["e1", "e2", "e3"],
    ) == "high"


@pytest.mark.parametrize("correctness", ["correct", "incorrect"])
def test_weighting_is_symmetric_for_clearly_judged_answers(correctness):
    assert _weight(technical_correctness=correctness, evidence=["one quote"]) == "high"
    assert _weight(technical_correctness=correctness) in {"low", "medium"}


def test_quotes_stored_under_each_concept_count_towards_the_weight():
    analysis = _analysis(
        demonstrated_concepts=["request timeouts", "idempotency"],
        concept_evidence=[
            ConceptEvidence(concept="request timeouts", evidence=["Sets a 2s deadline."]),
            ConceptEvidence(concept="idempotency", evidence=["Stores a key per payment."]),
        ],
    )

    assert AnswerEvaluator.quoted_evidence_count(analysis) == 2
    assert AnswerEvaluator().evaluate_answer("Q", "A", analysis).confidence == "high"


def test_each_quote_is_counted_once_wherever_it_is_stored():
    analysis = _analysis(
        technical_correctness="partially_correct",
        evidence=["Sets a 2s deadline.", "  "],
        concept_evidence=[
            ConceptEvidence(concept="request timeouts", evidence=["Sets a 2s deadline.", "Sets a 2s deadline. "]),
            ConceptEvidence(concept="idempotency", evidence=["Stores a key per payment."]),
        ],
    )

    assert AnswerEvaluator.quoted_evidence_count(analysis) == 2
    assert AnswerEvaluator().evaluate_answer("Q", "A", analysis).confidence == "medium"


def test_a_partially_correct_answer_needs_three_quotes_for_full_weight():
    assert _weight(technical_correctness="partially_correct", evidence=["e1", "e2"]) == "medium"
    assert _weight(technical_correctness="partially_correct", evidence=["e1", "e2", "e3"]) == "high"


def test_unknown_correctness_never_gets_full_weight_however_many_quotes():
    analysis = _analysis(
        technical_correctness="unknown",
        evidence=["e1", "e2", "e3"],
        concept_evidence=[ConceptEvidence(concept="x", evidence=["e4", "e5"])],
    )

    assert AnswerEvaluator().evaluate_answer("Q", "A", analysis).confidence == "medium"


def test_an_answer_that_could_not_be_judged_keeps_a_lower_weight():
    assert _weight(technical_correctness="unknown", evidence=["e1", "e2", "e3", "e4"]) == "medium"
    assert _weight(technical_correctness="unknown") == "low"


def test_an_incorrect_label_without_cited_evidence_is_not_full_weight():
    assert _weight(technical_correctness="incorrect", incorrect_concepts=["idempotency"]) == "medium"
    assert _weight(technical_correctness="incorrect") == "low"


# --- Corrected resume claims (item 7, change A) ----------------------------------------


def _claim() -> Claim:
    return Claim(claim_text=CLAIM_TEXT, category="quantitative", resume_evidence=CLAIM_TEXT)


def _claim_turn(relationship: str, **overrides) -> AnswerAnalysis:
    return _analysis(
        resume_claim_relationships=[
            ResumeClaimRelationship(claim_text=CLAIM_TEXT, relationship=relationship, evidence=f"{relationship} evidence")
        ],
        evidence=[f"{relationship} detail"],
        **overrides,
    )


def _claim_state(*relationships: str) -> ClaimVerification:
    tracker = KnowledgeStateTracker()
    state = None
    for relationship in relationships:
        state = tracker.update_from_answer(
            "Q", "A", _claim_turn(relationship), current_state=state, resume_claims=[_claim()],
            asked_claim_id=_claim().identity,
        )
    (verification,) = state.claim_verifications
    return verification


def _claim_score(verification: ClaimVerification) -> int | None:
    evaluation = AnswerEvaluator().evaluate_answer("Q", "A", _analysis(evidence=["e"]))
    return score_interview([evaluation], CandidateKnowledgeState(claim_verifications=[verification])).resume_claim_accuracy


def test_a_contradicted_claim_that_is_later_supported_is_capped_and_labelled():
    verification = _claim_state("supports", "contradicts", "supports")

    assert verification.status == "supported"
    assert verification.contradicted is True
    assert any(note.startswith("Supported after correction") for note in verification.notes)
    assert _claim_score(verification) == CORRECTED_CLAIM_CAP == 65


def test_the_cap_applies_even_to_a_strongly_supported_correction():
    verification = ClaimVerification(claim_text=CLAIM_TEXT, status="supported", confidence="high", contradicted=True)

    assert _claim_score(verification) == 65


def test_a_contradicted_claim_that_is_never_corrected_keeps_its_low_score():
    verification = _claim_state("supports", "contradicts")

    assert verification.status == "unsupported"
    assert verification.contradicted is True
    assert not any(note.startswith("Supported after correction") for note in verification.notes)
    assert _claim_score(verification) == 15


def test_a_vague_follow_up_does_not_count_as_a_correction():
    verification = _claim_state("contradicts", "unrelated")

    assert verification.status == "unsupported"
    assert _claim_score(verification) == 5


# --- A vague or off-topic answer never contradicts a claim ------------------------------


def _vague_turn(relationship: str, **overrides) -> AnswerAnalysis:
    fields = {"technical_correctness": "unknown", "completeness": "vague", "answer_relevance": "off_topic"}
    fields.update(overrides)
    return _claim_turn(relationship, **fields)


def _verify(*turns: AnswerAnalysis) -> ClaimVerification:
    tracker = KnowledgeStateTracker()
    state = None
    for analysis in turns:
        state = tracker.update_from_answer(
            "Q", "A", analysis, current_state=state, resume_claims=[_claim()], asked_claim_id=_claim().identity
        )
    (verification,) = state.claim_verifications
    return verification


@pytest.mark.parametrize(
    "overrides",
    [
        {},
        {"completeness": "vague", "answer_relevance": "high"},
        {"completeness": "complete", "answer_relevance": "off_topic"},
    ],
    ids=["vague-and-off-topic", "vague", "off-topic"],
)
def test_a_vague_or_off_topic_answer_leaves_the_claim_not_verified(overrides):
    verification = _verify(_vague_turn("contradicts", **overrides))

    assert (verification.status, verification.confidence, verification.contradicted) == ("uncertain", "low", False)
    assert verification.notes[0].startswith("Not verified")
    assert _claim_score(verification) == 50


def test_a_vague_answer_listing_the_claim_as_unsupported_still_only_leaves_it_not_verified():
    verification = _verify(_vague_turn("unrelated", unsupported_claims=[CLAIM_TEXT]))

    assert verification.status == "uncertain"
    assert verification.contradicted is False


def test_a_vague_answer_never_lowers_an_earlier_supported_claim():
    verification = _verify(_claim_turn("supports"), _vague_turn("contradicts"))

    assert verification.status == "supported"
    assert verification.contradicted is False
    assert _claim_score(verification) == 100


def test_vague_then_conflicting_then_corrected_counts_only_the_conflicting_statement():
    """The pattern from the latest interview: only the swapped FAISS/BM25 answer contradicts."""
    vague = _vague_turn("contradicts")
    conflicting = _claim_turn("contradicts", technical_correctness="incorrect", completeness="partial")
    corrected = _claim_turn("supports")

    after_vague = _verify(vague)
    after_conflict = _verify(vague, conflicting)
    final = _verify(vague, conflicting, corrected)

    assert after_vague.contradicted is False
    assert (after_conflict.status, after_conflict.contradicted) == ("unsupported", True)
    assert (final.status, final.contradicted) == ("supported", True)
    assert _claim_score(final) == 65


def test_the_analyser_marks_a_vague_answers_claim_relationships_not_verified():
    analyzer = AnswerAnalyzer()
    analyzer.llm_client = MagicMock()
    analyzer.llm_client.generate_structured.return_value = _vague_turn("contradicts")

    analysis = analyzer.analyze_answer("Q", "I just used the best tools and it worked well")

    assert [item.relationship for item in analysis.resume_claim_relationships] == [NOT_VERIFIED]
    prompt = analyzer.llm_client.generate_structured.call_args[0][0]
    assert '"contradicts" only when the answer states something that conflicts with the claim' in prompt
    assert "A vague, evasive, or off-topic answer neither supports nor contradicts a claim" in prompt


def test_the_analyser_keeps_a_clear_answers_contradiction():
    analyzer = AnswerAnalyzer()
    analyzer.llm_client = MagicMock()
    analyzer.llm_client.generate_structured.return_value = _claim_turn(
        "contradicts", technical_correctness="incorrect"
    )

    analysis = analyzer.analyze_answer("Q", "BM25 understands meaning and FAISS matches keywords.")

    assert [item.relationship for item in analysis.resume_claim_relationships] == ["contradicts"]


def test_a_claim_that_was_never_contradicted_is_not_capped():
    verification = _claim_state("supports", "supports")

    assert verification.contradicted is False
    assert _claim_score(verification) == 100


# --- The narrative uses the latest state (item 5, change E) ----------------------------


def _state() -> CandidateKnowledgeState:
    return CandidateKnowledgeState(
        concept_states=[
            ConceptState(concept="request timeouts", confidence="high", demonstrated=True),
            ConceptState(concept="idempotency", confidence="high", demonstrated=True, recovered=True),
            ConceptState(concept="circuit breakers", confidence="low", missing=True),
        ]
    )


def _evaluation() -> AnswerEvaluation:
    return AnswerEvaluator().evaluate_answer("Q", "A", _analysis(evidence=["e1", "e2", "e3"]))


def _generator(**narrative) -> FinalAssessmentGenerator:
    generator = FinalAssessmentGenerator()
    generator.llm_client = MagicMock()
    generator.llm_client.generate_structured.return_value = MagicMock(**narrative)
    return generator


def test_the_prompt_gives_each_concepts_latest_state_and_forbids_resolved_weaknesses():
    generator = _generator(strengths=["s"], weaknesses=[], summary="Summary.")

    generator.generate("i1", "APIs", [_evaluation()], _state())

    prompt = generator.llm_client.generate_structured.call_args[0][0]
    assert "- idempotency: recovered after a follow-up: an earlier answer was wrong" in prompt
    assert "- circuit breakers: the candidate did not demonstrate it" in prompt
    # Plain sentences only: no stored field names for the model to copy.
    assert "status=" not in prompt and "confidence=" not in prompt
    assert 'Describe a recovered concept as "recovered after a follow-up"' in prompt
    assert "If there are none, return an empty list." in " ".join(prompt.split())


def test_a_weakness_about_a_recovered_concept_is_removed():
    generator = _generator(
        strengths=["Clear on request timeouts."],
        weaknesses=["Idempotency was explained incorrectly.", "Circuit breakers were not covered."],
        summary="Solid overall.",
    )

    assessment = generator.generate("i1", "APIs", [_evaluation()], _state())

    assert assessment.weaknesses == ["Circuit breakers were not covered."]
    assert assessment.strengths == ["Clear on request timeouts.", "idempotency: recovered after a follow-up."]


def test_a_weakness_naming_both_a_resolved_and_an_unresolved_concept_is_kept():
    generator = _generator(
        strengths=["s"],
        weaknesses=["Request timeouts were fine but circuit breakers were not covered."],
        summary="Summary.",
    )

    assessment = generator.generate("i1", "APIs", [_evaluation()], _state())

    assert assessment.weaknesses == ["Request timeouts were fine but circuit breakers were not covered."]


def test_when_every_weakness_is_removed_the_section_says_none_are_unresolved():
    generator = _generator(
        strengths=["s"],
        weaknesses=["Idempotency was wrong at first.", "Request timeouts needed work."],
        summary="Summary.",
    )
    state = _state()
    state.concept_states = state.concept_states[:2]

    assessment = generator.generate("i1", "APIs", [_evaluation()], state)

    assert assessment.weaknesses == [NO_UNRESOLVED_WEAKNESSES]


def test_an_empty_weakness_list_from_the_model_is_accepted_not_invented():
    generator = _generator(strengths=["s"], weaknesses=[], summary="Summary.")
    state = _state()
    state.concept_states = state.concept_states[:2]

    assessment = generator.generate("i1", "APIs", [_evaluation()], state)

    assert assessment.summary == "Summary."
    assert assessment.weaknesses == [NO_UNRESOLVED_WEAKNESSES]


def test_the_template_never_lists_a_recovered_concept_as_a_weakness():
    generator = _generator()
    generator.llm_client.generate_structured.side_effect = RuntimeError("Gemini unavailable")

    assessment = generator.generate("i1", "APIs", [_evaluation()], _state())

    assert assessment.weaknesses == ["circuit breakers was not demonstrated."]
    assert "idempotency: recovered after a follow-up." in assessment.strengths
    assert not any("idempotency" in item and "recovered" not in item for item in assessment.strengths)
    assert "idempotency was recovered after a follow-up." in assessment.summary


def test_a_recovered_concept_already_mentioned_in_strengths_is_not_repeated():
    generator = _generator(
        strengths=["Recovered well on Idempotency once prompted.", "Clear on request timeouts.", "Clear on request timeouts."],
        weaknesses=["Circuit breakers were not covered."],
        summary="Summary.",
    )

    assessment = generator.generate("i1", "APIs", [_evaluation()], _state())

    assert assessment.strengths == ["Recovered well on Idempotency once prompted.", "Clear on request timeouts."]


def test_a_slow_summary_call_falls_back_to_the_template_in_time():
    release = threading.Event()
    generator = FinalAssessmentGenerator(narrative_timeout_seconds=0.2)
    generator.llm_client = MagicMock()
    generator.llm_client.generate_structured.side_effect = lambda *args: release.wait(5)

    started = time.monotonic()
    try:
        assessment = generator.generate("i1", "APIs", [_evaluation()], _state())
    finally:
        release.set()

    assert time.monotonic() - started < 2
    assert assessment.summary.startswith("Across the interview on APIs")


def test_the_summary_limit_defaults_to_about_25_seconds():
    assert FinalAssessmentGenerator().narrative_timeout_seconds == pytest.approx(25)


# --- Challenges never reveal the correct answer (item 4) -------------------------------


def _challenge_prompt() -> str:
    generator = QuestionGenerator()
    generator.llm_client = MagicMock()
    generator.llm_client.generate_structured.return_value = GeneratedQuestion(
        question="Walk me through what happens to a retried payment request.",
        target_concept="idempotency",
        difficulty="medium",
        intent="CHALLENGE",
        evaluation_focus=["idempotency"],
    )
    generator.generate_question(
        decision=InterviewDecision(
            action="CHALLENGE",
            target_concept="idempotency",
            reasoning="The candidate said retries are always safe; the correct answer requires idempotency keys.",
            reasoning_evidence=["Said retrying a POST can never double-charge."],
            difficulty_direction="maintain",
            confidence="high",
        ),
        difficulty="medium",
    )
    return generator.llm_client.generate_structured.call_args[0][0]


def test_challenge_prompt_forbids_revealing_the_correct_answer():
    prompt = _challenge_prompt()

    assert "CHALLENGE: Professionally challenge an incorrect or unsupported statement" in prompt
    assert "without revealing the correct answer" in prompt
    assert "never state, hint at, or confirm the correct answer" in prompt
    assert "never say which\n  part of the candidate's answer was wrong" in prompt


def test_challenge_prompt_marks_the_evaluation_as_background_only():
    prompt = _challenge_prompt()

    assert "background for you alone. Never quote them" in prompt
    assert prompt.index("background for you alone") < prompt.index("=== EVALUATION EVIDENCE ===")
