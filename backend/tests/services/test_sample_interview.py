"""The public sample must match what the current pipeline produces."""

from unittest.mock import patch

from app.ai.llm import gemini_provider
from app.services import sample_interview


def test_the_stored_sample_matches_a_fresh_run():
    stored = sample_interview.FIXTURE_PATH.read_text(encoding="utf-8")
    rebuilt = sample_interview.render_fixture(sample_interview.build_sample())
    assert rebuilt == stored, (
        "The /sample fixture is out of date. Rebuild it with "
        "`python -m app.services.sample_interview` from backend/ and review the diff."
    )


def test_building_the_sample_never_calls_a_model():
    with patch.object(gemini_provider, "call_with_retry", side_effect=AssertionError("model called")):
        data = sample_interview.build_sample()
    assert data["fictional"] is True
    assert "fictional" in data["candidate"]["name"]


def test_the_sample_shows_each_kind_of_answer():
    data = sample_interview.build_sample()
    analyses = [turn["answer_analysis"] for turn in data["interview"]["turns"]]
    assert [a["technical_correctness"] for a in analyses] == ["correct", "unknown", "incorrect", "correct", "correct"]
    assert analyses[1]["completeness"] == "vague"
    assert analyses[4]["technical_depth"] == "deep"
    concepts = {c["concept"]: c for c in data["interview"]["knowledge_state"]["concept_states"]}
    assert concepts["transaction isolation"]["recovered"] is True
    claims = {c["claim_text"]: c for c in data["interview"]["knowledge_state"]["claim_verifications"]}
    assert claims[sample_interview.BILLING_CLAIM]["contradicted"] is True
    assert data["assessment"]["turns_assessed"] == 5
