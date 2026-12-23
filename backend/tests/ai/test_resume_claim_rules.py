"""Item 6: one claim per checkable thing, support must be shown, untested claims say so."""

from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
from app.ai.knowledge_intelligence.claims import NOT_VERIFIED, reconcile_claim_relationships
from app.ai.knowledge_intelligence.knowledge_state import KnowledgeStateTracker
from app.ai.resume_intelligence.processor import ResumeProcessor
from app.schemas.answer import AnswerAnalysis
from app.schemas.knowledge_state import ClaimVerification
from app.schemas.resume import Claim

CLAIM = "Used Spark for the recommendation service"


def _analysis(relationship: str, evidence: str | None, **overrides) -> AnswerAnalysis:
    fields = dict(
        technical_correctness="correct",
        demonstrated_concepts=["Spark"],
        missing_concepts=[],
        incorrect_concepts=[],
        reasoning_quality="adequate",
        answer_relevance="high",
        technical_depth="moderate",
        completeness="partial",
        unsupported_claims=[],
        resume_claim_relationships=[{"claim_text": CLAIM, "relationship": relationship, "evidence": evidence}],
        recommended_actions=["probe_deeper"],
        evidence=["Described partitioning the ratings by user."],
    )
    fields.update(overrides)
    return AnswerAnalysis(**fields)


def _claim() -> Claim:
    return Claim(claim_text=CLAIM, category="technical", resume_evidence="Built a recommender in Python and Spark.")


def _verify(analysis: AnswerAnalysis, previous: ClaimVerification | None = None) -> ClaimVerification:
    tracker = KnowledgeStateTracker()
    state = tracker.update_from_answer(
        question="How did you use Spark?",
        answer="An answer.",
        answer_analysis=analysis,
        current_state=None,
        resume_claims=[_claim()],
    )
    verification = state.claim_verifications[0]
    if previous is None:
        return verification
    return tracker._merge_claim_verification(previous, verification)


def test_supports_without_quoted_evidence_is_not_verified():
    reconciled = reconcile_claim_relationships(_analysis("supports", None))
    assert reconciled.resume_claim_relationships[0].relationship == NOT_VERIFIED
    blank = reconcile_claim_relationships(_analysis("supports", "   "))
    assert blank.resume_claim_relationships[0].relationship == NOT_VERIFIED


def test_supports_with_evidence_and_other_links_are_kept():
    for relationship, evidence in [
        ("supports", "Partitioned the ratings matrix by user in Spark."),
        ("clarifies", None),
        ("contradicts", None),
        ("unrelated", None),
    ]:
        reconciled = reconcile_claim_relationships(_analysis(relationship, evidence))
        assert reconciled.resume_claim_relationships[0].relationship == relationship


def test_a_claim_is_never_supported_without_shown_evidence():
    verification = _verify(_analysis("supports", None))
    assert verification.status != "supported"
    assert verification.tested is False


def test_a_claim_that_only_came_up_is_not_tested():
    for relationship in ("unrelated", NOT_VERIFIED):
        assert _verify(_analysis(relationship, None)).tested is False
    # A vague answer tests nothing, whatever link the model gave it.
    assert _verify(_analysis("supports", "Spark.", completeness="vague")).tested is False


def test_supported_contradicted_or_clarified_claims_are_tested():
    assert _verify(_analysis("supports", "Partitioned the ratings by user in Spark.")).tested is True
    assert _verify(_analysis("contradicts", "Said the service used pandas only.")).tested is True
    assert _verify(_analysis("clarifies", "Used Spark for the batch job only.")).tested is True


def test_once_tested_a_claim_stays_tested():
    tested = _verify(_analysis("clarifies", "Used Spark for the batch job only."))
    later = _verify(_analysis("unrelated", None), previous=tested)
    assert later.tested is True


def test_records_stored_before_the_field_read_as_tested():
    stored = ClaimVerification.model_validate(
        {"claim_text": CLAIM, "status": "uncertain", "confidence": "low"}
    )
    assert stored.tested is True


def test_the_resume_prompt_asks_for_one_claim_per_skill_technology_or_result():
    prompt = ResumeProcessor._build_analysis_prompt("Built a recommender in Python and Spark.")
    assert "one skill, one\ntechnology, or one result" in prompt
    assert "share the same resume evidence quote" in prompt


def test_the_answer_prompt_says_partial_support_is_not_support():
    analyzer = AnswerAnalyzer.__new__(AnswerAnalyzer)
    prompt = analyzer._build_analysis_prompt(
        question="How did you use Spark?",
        answer="I used it for the batch job.",
        candidate_profile=None,
        interview_context=None,
        known_concepts=[],
    )
    assert "Supporting part of a claim does not support all of" in prompt
    assert "quote the part of\n  the answer" in prompt
