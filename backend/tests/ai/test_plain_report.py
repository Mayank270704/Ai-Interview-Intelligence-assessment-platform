"""The report shows plain sentences, scores only tested claims, and early-career questions stay in scope."""

from unittest.mock import MagicMock

import pytest

from app.ai.assessment.generator import NO_UNRESOLVED_WEAKNESSES, FinalAssessmentGenerator, _AssessmentNarrative
from app.ai.assessment.plain_text import has_internal_fields, plain_items, readable_concept
from app.ai.assessment.scorer import score_interview
from app.ai.question_engine.generator import EARLY_CAREER_SCOPE, QuestionGenerator, beyond_early_career
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.interview_decision import InterviewDecision
from app.schemas.knowledge_state import CandidateKnowledgeState, ClaimVerification, ConceptState
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateIdentity, CandidateProfile, Experience, Project


def _evaluation() -> AnswerEvaluation:
    return AnswerEvaluation(
        technical_correctness="moderate", conceptual_understanding="moderate", completeness="partial",
        technical_depth="moderate", reasoning_quality="moderate", relevance="high",
        application_ability="limited", confidence="high",
    )


def _claim(text: str, status: str, tested: bool) -> ClaimVerification:
    return ClaimVerification(claim_text=text, status=status, confidence="high", tested=tested)


# --- Internal fields ------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "Built a FAISS index: status=uncertain, confidence=low",
        "status: unsupported",
        "Confidence: low on the chunking claim.",
        "The answer was off_topic.",
        "Answer was partially_correct about recall.",
        "general_response was weak.",
        "INVESTIGATE_CLAIM on the CNN project.",
    ],
)
def test_internal_fields_are_detected(text):
    assert has_internal_fields(text)


@pytest.mark.parametrize(
    "text",
    [
        "Explained how chunk size affects retrieval quality.",
        "Could not explain why FAISS was chosen over a plain list search.",
        "Used top-k retrieval with k=5 and batch_size=32.",
        "The answer supports the claim about the Flask deployment.",
        "Idempotency: recovered after a follow-up.",
    ],
)
def test_plain_sentences_pass(text):
    assert not has_internal_fields(text)


def test_plain_items_drop_internal_fields_and_repeats():
    assert plain_items(["A plain point.", "x: status=uncertain, confidence=low", " ", "A plain point."]) == [
        "A plain point."
    ]


def test_concept_names_are_readable():
    assert readable_concept("fine_tuning") == "fine tuning"
    assert readable_concept("general_response") == "General answer quality"
    assert readable_concept("Retrieval-augmented generation") == "Retrieval-augmented generation"


def _generator(narrative: _AssessmentNarrative) -> FinalAssessmentGenerator:
    generator = FinalAssessmentGenerator()
    generator.llm_client = MagicMock()
    generator.llm_client.generate_structured.return_value = narrative
    return generator


def _state() -> CandidateKnowledgeState:
    return CandidateKnowledgeState(
        concept_states=[
            ConceptState(concept="chunking", confidence="high", demonstrated=True),
            ConceptState(concept="vector_indexes", confidence="low", missing=True),
        ],
        claim_verifications=[
            _claim("Trained a CNN for leaf disease", "supported", tested=True),
            _claim("Built a FAISS index over course notes", "uncertain", tested=False),
        ],
    )


def test_raw_field_lines_never_reach_the_report():
    generator = _generator(
        _AssessmentNarrative(
            strengths=["Explained chunking clearly.", "chunking: status=demonstrated, confidence=high"],
            weaknesses=["Built a FAISS index over course notes: status=uncertain, confidence=low",
                        "Did not show how a vector index finds neighbours."],
            summary="A solid start on retrieval basics.",
        )
    )
    report = generator.generate("i1", "RAG", [_evaluation()], _state())
    assert report.strengths == ["Explained chunking clearly."]
    assert report.weaknesses == ["Did not show how a vector index finds neighbours."]
    for item in [*report.strengths, *report.weaknesses, report.summary]:
        assert not has_internal_fields(item)


def test_a_summary_with_internal_fields_falls_back_to_the_plain_template():
    generator = _generator(
        _AssessmentNarrative(strengths=["Explained chunking."], weaknesses=[], summary="status=uncertain overall.")
    )
    report = generator.generate("i1", "RAG", [_evaluation()], _state())
    assert "status=" not in report.summary
    assert not any(has_internal_fields(item) for item in [*report.strengths, *report.weaknesses, report.summary])
    assert "vector indexes was not demonstrated." in report.weaknesses


def test_an_untested_claim_is_never_an_area_to_improve():
    generator = _generator(
        _AssessmentNarrative(
            strengths=["Explained chunking."],
            weaknesses=["Could not back up: Built a FAISS index over course notes."],
            summary="Summary.",
        )
    )
    report = generator.generate("i1", "RAG", [_evaluation()], _state())
    assert report.weaknesses == [NO_UNRESOLVED_WEAKNESSES]

    prompt = generator.llm_client.generate_structured.call_args[0][0]
    assert "Trained a CNN for leaf disease" in prompt
    assert "Built a FAISS index over course notes" not in prompt
    assert "status=" not in prompt and "confidence=" not in prompt


# --- Scoring only tested claims -------------------------------------------------


def test_only_tested_claims_are_scored():
    state = CandidateKnowledgeState(
        claim_verifications=[
            _claim("Asked and supported", "supported", tested=True),
            _claim("Only mentioned, unsupported", "unsupported", tested=False),
        ]
    )
    assert score_interview([_evaluation()], state).resume_claim_accuracy == 100


def test_with_no_tested_claim_the_dimension_is_not_scored():
    state = CandidateKnowledgeState(claim_verifications=[_claim("Only mentioned", "unsupported", tested=False)])
    scored = score_interview([_evaluation()], state)
    assert scored.resume_claim_accuracy is None
    # The overall score is then the average of the four other dimensions only.
    four = [scored.technical_knowledge, scored.knowledge_depth, scored.problem_solving, scored.communication]
    assert scored.overall_score == round(sum(four) / 4)


# --- Early-career scope -----------------------------------------------------------


def _fresher() -> CandidateProfile:
    return CandidateProfile(
        identity=CandidateIdentity(full_name="Sam Fresher"),
        projects=[Project(name="StudyBuddy RAG app", description="Search over my course notes with FAISS.")],
    )


def _senior() -> CandidateProfile:
    return CandidateProfile(
        identity=CandidateIdentity(full_name="Alex Senior"),
        experience=[Experience(company="Acme", position="Staff Engineer", start_date="Jan 2015", end_date="Present")],
    )


def _decision() -> InterviewDecision:
    return InterviewDecision(action="DEEPEN", target_concept="vector search", reasoning="r", confidence="medium")


def _question_generator(*texts: str) -> QuestionGenerator:
    generator = QuestionGenerator()
    generator.llm_client = MagicMock()
    generator.llm_client.generate_structured.side_effect = [
        GeneratedQuestion(question=text, target_concept="vector search", difficulty="easy", intent="DEEPEN")
        for text in texts
    ]
    return generator


def test_large_scale_topics_are_flagged_unless_the_resume_has_them():
    question = "How would you apply product quantization to index a billion vectors across shards?"
    assert beyond_early_career(question, "Project: StudyBuddy | FAISS") == ["quantization", "billion", "shards"]
    assert beyond_early_career(question, "Thesis on product quantization of a billion vectors with shards") == []
    assert beyond_early_career("Why did you pick FAISS for your notes app?", "") == []


def test_a_fresher_gets_the_scope_rule_and_a_billion_scale_draft_is_asked_again():
    generator = _question_generator(
        "How would you quantize a billion-vector index?",
        "Why did you choose FAISS for StudyBuddy, and what would you change for ten times more notes?",
    )
    question = generator.generate_question(decision=_decision(), difficulty="easy", candidate_profile=_fresher())

    first_prompt = generator.llm_client.generate_structured.call_args_list[0][0][0]
    second_prompt = generator.llm_client.generate_structured.call_args_list[1][0][0]
    assert EARLY_CAREER_SCOPE in first_prompt
    assert "Your previous draft asked about quantize, billion" in second_prompt
    assert question.question.startswith("Why did you choose FAISS")


def test_a_senior_or_a_junior_who_chose_hard_gets_no_scope_rule():
    generator = _question_generator("How would you quantize a billion-vector index?")
    generator.generate_question(decision=_decision(), difficulty="hard", candidate_profile=_senior())
    assert EARLY_CAREER_SCOPE not in generator.llm_client.generate_structured.call_args[0][0]

    generator = _question_generator("How would you quantize a billion-vector index?")
    generator.generate_question(
        decision=_decision(), difficulty="hard", candidate_profile=_fresher(), early_career=False
    )
    assert generator.llm_client.generate_structured.call_count == 1
    assert EARLY_CAREER_SCOPE not in generator.llm_client.generate_structured.call_args[0][0]
