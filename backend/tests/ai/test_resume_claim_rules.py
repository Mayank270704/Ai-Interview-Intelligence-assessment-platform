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


def _verify(
    analysis: AnswerAnalysis, previous: ClaimVerification | None = None, asked: bool = False
) -> ClaimVerification:
    tracker = KnowledgeStateTracker()
    state = tracker.update_from_answer(
        question="How did you use Spark?",
        answer="An answer.",
        answer_analysis=analysis,
        current_state=None,
        resume_claims=[_claim()],
        asked_claim_id=_claim().identity if asked else None,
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
    # Whatever the answer said about it, a claim no question asked about is not tested.
    for relationship, evidence in [
        ("unrelated", None),
        (NOT_VERIFIED, None),
        ("supports", "Partitioned the ratings by user in Spark."),
        ("contradicts", "Said the service used pandas only."),
        ("clarifies", "Used Spark for the batch job only."),
    ]:
        assert _verify(_analysis(relationship, evidence)).tested is False


def test_only_a_claim_asked_about_directly_is_tested():
    assert _verify(_analysis("supports", "Partitioned the ratings by user in Spark."), asked=True).tested is True
    assert _verify(_analysis("contradicts", "Said the service used pandas only."), asked=True).tested is True
    # Asked directly, even an answer that never names the claim tests it.
    asked = _verify(_analysis("unrelated", None), asked=True)
    assert asked.tested is True
    assert asked.status == "uncertain"


def test_once_tested_a_claim_stays_tested():
    tested = _verify(_analysis("clarifies", "Used Spark for the batch job only."), asked=True)
    later = _verify(_analysis("supports", "Spark again."), previous=tested)
    assert later.tested is True


def test_a_directly_asked_claim_the_candidate_does_not_know_is_not_supported():
    tracker = KnowledgeStateTracker()
    state = tracker.update_from_answer(
        question="How did you use Spark?",
        answer="I don't know.",
        answer_analysis=_analysis("unrelated", None),
        resume_claims=[_claim()],
        asked_claim_id=_claim().identity,
        dont_know=True,
    )
    (verification,) = state.claim_verifications
    assert verification.tested is True
    assert (verification.status, verification.confidence) == ("unsupported", "low")
    assert "vague" not in " ".join(verification.notes).lower()


def test_a_claim_that_only_came_up_is_never_resolved():
    # Supported strongly, but never asked: it stays pending so it can still be asked.
    tracker = KnowledgeStateTracker()
    analysis = _analysis("supports", "Partitioned the ratings by user in Spark.")
    analysis = analysis.model_copy(update={"evidence": ["a", "b"]})
    state = tracker.update_from_answer("Q", "A", analysis, resume_claims=[_claim()])
    assert state.claim_verifications[0].tested is False
    assert tracker.sufficiently_verified_claim_ids(state) == []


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


# --- Support must quote the answer itself ------------------------------------------

DASHBOARD_ANSWER = (
    "I built it in Streamlit, with one home page and five analysis pages. Each page has filters for city, "
    "role and salary."
)
DASHBOARD_EVIDENCE = (
    "I built it in Streamlit with one home page and five analysis pages... exploring the 15,886 job postings"
)


def test_support_keeps_only_the_excerpts_really_in_the_answer():
    reconciled = reconcile_claim_relationships(_analysis("supports", DASHBOARD_EVIDENCE), DASHBOARD_ANSWER)
    link = reconciled.resume_claim_relationships[0]
    assert link.relationship == "supports"
    # The answer's own words, punctuation included; the invented excerpt is gone.
    assert link.evidence == "I built it in Streamlit, with one home page and five analysis pages"


def test_support_with_no_real_quote_is_not_verified():
    for evidence in (
        "exploring the 15,886 job postings",
        "The candidate explained the dashboard layout.",
        "Streamlit",
    ):
        reconciled = reconcile_claim_relationships(_analysis("supports", evidence), DASHBOARD_ANSWER)
        assert reconciled.resume_claim_relationships[0].relationship == NOT_VERIFIED, evidence


def test_quotes_are_checked_ignoring_case_spacing_punctuation_and_quote_marks():
    from app.ai.knowledge_intelligence.claims import quote_from_answer

    assert quote_from_answer("\u201Ci BUILT it in streamlit  with one home page\u201D", DASHBOARD_ANSWER) == (
        "I built it in Streamlit, with one home page"
    )
    assert quote_from_answer("'each page has filters for city role and salary.'", DASHBOARD_ANSWER) == (
        "Each page has filters for city, role and salary"
    )
    # Literal dots in code are punctuation, not an ellipsis between excerpts.
    assert quote_from_answer("SELECT ... FOR UPDATE on the row", "we used SELECT ... FOR UPDATE on the row") == (
        "SELECT ... FOR UPDATE on the row"
    )
    # Whole words only.
    assert quote_from_answer("built it in Stream", DASHBOARD_ANSWER) is None


def test_other_relationships_keep_their_evidence():
    for relationship in ("clarifies", "contradicts"):
        reconciled = reconcile_claim_relationships(_analysis(relationship, DASHBOARD_EVIDENCE), DASHBOARD_ANSWER)
        link = reconciled.resume_claim_relationships[0]
        assert (link.relationship, link.evidence) == (relationship, DASHBOARD_EVIDENCE)


def test_the_analyzer_checks_support_against_the_answer():
    from unittest.mock import MagicMock

    analyzer = AnswerAnalyzer()
    analyzer.llm_client = MagicMock()
    analyzer.llm_client.generate_structured.return_value = _analysis("supports", "exploring the 15,886 job postings")
    invented = analyzer.analyze_answer(question="How did you build the dashboard?", answer=DASHBOARD_ANSWER)
    assert invented.resume_claim_relationships[0].relationship == NOT_VERIFIED

    analyzer.llm_client.generate_structured.return_value = _analysis("supports", DASHBOARD_EVIDENCE)
    real = analyzer.analyze_answer(question="How did you build the dashboard?", answer=DASHBOARD_ANSWER)
    assert real.resume_claim_relationships[0].relationship == "supports"
    assert real.resume_claim_relationships[0].evidence.startswith("I built it in Streamlit,")
