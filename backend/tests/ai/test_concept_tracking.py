"""Concept reuse across answers, covered concepts, and recovery after a follow-up.

Every LLM call is mocked: these tests pin what the code does with the model's output
and what the analyser asks the model to do.
"""

from unittest.mock import MagicMock

from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
from app.ai.knowledge_intelligence.concepts import concept_key, reconcile_analysis_concepts
from app.ai.knowledge_intelligence.knowledge_state import KnowledgeStateTracker
from app.schemas.answer import AnswerAnalysis, ConceptEvidence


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


def _analyzer_returning(analysis: AnswerAnalysis) -> AnswerAnalyzer:
    analyzer = AnswerAnalyzer()
    analyzer.llm_client = MagicMock()
    analyzer.llm_client.generate_structured.return_value = analysis
    return analyzer


def _prompt_of(analyzer: AnswerAnalyzer) -> str:
    return analyzer.llm_client.generate_structured.call_args[0][0]


# --- The analyser is given the tracked names and told when to reuse them -------------


def test_analyzer_prompt_lists_tracked_concepts_and_reuse_rules():
    analyzer = _analyzer_returning(_analysis())

    analyzer.analyze_answer(
        "How do you stop a slow dependency hanging a request?",
        "I give every outbound call a deadline.",
        known_concepts=["request timeouts", "retries with backoff"],
    )

    prompt = _prompt_of(analyzer)
    assert "Concepts already tracked in this interview:" in prompt
    assert "- request timeouts" in prompt
    assert "- retries with backoff" in prompt
    assert "use the tracked\n  name exactly" in prompt
    assert "Reuse a tracked name only when the meaning is the same" in prompt
    assert "related but different concept" in prompt


def test_analyzer_prompt_says_none_tracked_on_the_first_answer():
    analyzer = _analyzer_returning(_analysis())

    analyzer.analyze_answer("Q", "A")

    assert (
        "Concepts already tracked in this interview:\n"
        '<untrusted_data source="concepts named from the candidate\'s earlier answers">\nNone yet.\n</untrusted_data>'
    ) in _prompt_of(analyzer)


def test_analyzer_prompt_says_a_concept_is_missing_only_when_not_covered_in_any_wording():
    analyzer = _analyzer_returning(_analysis())

    analyzer.analyze_answer("Q", "A", known_concepts=["idempotency"])

    prompt = _prompt_of(analyzer)
    assert "missing_concepts only when the answer does not address it at all, in\n  any wording" in prompt
    assert "Each concept appears in at most one of" in prompt


def test_analyzer_output_takes_the_tracked_spelling_of_a_concept():
    analyzer = _analyzer_returning(
        _analysis(
            demonstrated_concepts=["Request-Timeouts"],
            concept_evidence=[ConceptEvidence(concept="request_timeouts", evidence=["Sets a 2s deadline."])],
        )
    )

    analysis = analyzer.analyze_answer("Q", "A", known_concepts=["request timeouts"])

    assert analysis.demonstrated_concepts == ["request timeouts"]
    assert analysis.concept_evidence == [
        ConceptEvidence(concept="request timeouts", evidence=["Sets a 2s deadline."])
    ]


# --- A covered concept is never also missing (item 3) --------------------------------


def test_a_concept_the_answer_covered_is_removed_from_missing():
    analyzer = _analyzer_returning(
        _analysis(
            demonstrated_concepts=["idempotency"],
            incorrect_concepts=["retry budgets"],
            missing_concepts=["Idempotency", "retry budgets", "circuit breakers"],
        )
    )

    analysis = analyzer.analyze_answer("Q", "A", known_concepts=[])

    assert analysis.demonstrated_concepts == ["idempotency"]
    assert analysis.incorrect_concepts == ["retry budgets"]
    assert analysis.missing_concepts == ["circuit breakers"]


def test_tracker_does_not_mark_a_covered_concept_missing():
    state = KnowledgeStateTracker().update_from_answer(
        "Q",
        "A",
        _analysis(demonstrated_concepts=["idempotency"], missing_concepts=["idempotency"]),
    )

    (concept,) = state.concept_states
    assert concept.demonstrated is True
    assert concept.missing is False
    assert "Needs follow-up" not in state.summary


# --- Related but different concepts are never merged (change D) ----------------------


def test_related_but_different_concepts_are_not_merged():
    analysis = reconcile_analysis_concepts(
        _analysis(demonstrated_concepts=["connection pooling", "request timeout budgets", "C#"]),
        known_concepts=["connection timeouts", "request timeouts", "C++"],
    )

    assert analysis.demonstrated_concepts == ["connection pooling", "request timeout budgets", "C#"]


def test_tracker_keeps_related_but_different_concepts_as_separate_entries():
    tracker = KnowledgeStateTracker()
    state = tracker.update_from_answer(
        "Q", "A", _analysis(technical_correctness="incorrect", incorrect_concepts=["caching"])
    )

    state = tracker.update_from_answer(
        "Q", "A", _analysis(demonstrated_concepts=["cache invalidation"]), current_state=state
    )

    by_name = {concept.concept: concept for concept in state.concept_states}
    assert set(by_name) == {"caching", "cache invalidation"}
    assert by_name["caching"].incorrect is True
    assert by_name["caching"].recovered is False
    assert by_name["cache invalidation"].recovered is False
    assert "Needs follow-up: caching." in state.summary


def test_concept_key_ignores_spelling_only():
    assert concept_key("Request-Timeouts") == concept_key(" request_timeouts ") == "request timeouts"
    assert concept_key("C++") != concept_key("C#")
    assert concept_key("connection pooling") != concept_key("connection timeouts")


# --- A later correct answer updates the old concept (item 2) -------------------------


def _wrong_then_right(second_name: str = "request timeouts"):
    tracker = KnowledgeStateTracker()
    wrong = tracker.update_from_answer(
        "Q1",
        "A1",
        _analysis(
            technical_correctness="incorrect",
            incorrect_concepts=["request timeouts"],
            reasoning_quality="weak",
            concept_evidence=[
                ConceptEvidence(concept="request timeouts", evidence=["Said timeouts make retries unnecessary."])
            ],
        ),
    )
    right = tracker.update_from_answer(
        "Q2",
        "A2",
        _analysis(
            demonstrated_concepts=[second_name],
            reasoning_quality="strong",
            concept_evidence=[
                ConceptEvidence(concept=second_name, evidence=["Explained deadlines propagate to downstream calls."])
            ],
        ),
        current_state=wrong,
    )
    return wrong, right


def test_a_later_correct_answer_updates_the_concept_and_keeps_the_earlier_mistake():
    wrong, right = _wrong_then_right()

    assert "Needs follow-up: request timeouts." in wrong.summary
    (concept,) = right.concept_states
    assert concept.concept == "request timeouts"
    assert concept.demonstrated is True
    assert concept.incorrect is False
    assert concept.missing is False
    assert concept.recovered is True
    assert concept.confidence == "high"
    assert concept.evidence == [
        "Said timeouts make retries unnecessary.",
        "Explained deadlines propagate to downstream calls.",
    ]


def test_running_notes_are_rebuilt_from_the_latest_state():
    _, right = _wrong_then_right()

    assert right.summary == "Recovered after a follow-up: request timeouts."
    assert "Needs follow-up" not in right.summary


def test_a_respelled_name_still_reaches_the_tracked_concept():
    _, right = _wrong_then_right(second_name="Request Timeouts")

    (concept,) = right.concept_states
    assert concept.concept == "request timeouts"
    assert concept.recovered is True


def test_getting_a_recovered_concept_wrong_again_needs_follow_up_again():
    tracker = KnowledgeStateTracker()
    _, right = _wrong_then_right()

    again = tracker.update_from_answer(
        "Q3",
        "A3",
        _analysis(technical_correctness="incorrect", incorrect_concepts=["request timeouts"]),
        current_state=right,
    )

    (concept,) = again.concept_states
    assert concept.incorrect is True
    assert concept.recovered is False
    assert again.summary == "Needs follow-up: request timeouts."


def test_an_unrelated_later_answer_leaves_a_mistake_unresolved():
    tracker = KnowledgeStateTracker()
    wrong, _ = _wrong_then_right()

    later = tracker.update_from_answer(
        "Q2", "A2", _analysis(demonstrated_concepts=["load shedding"]), current_state=wrong
    )

    by_name = {concept.concept: concept for concept in later.concept_states}
    assert by_name["request timeouts"].incorrect is True
    assert by_name["request timeouts"].recovered is False
    assert "Needs follow-up: request timeouts." in later.summary
