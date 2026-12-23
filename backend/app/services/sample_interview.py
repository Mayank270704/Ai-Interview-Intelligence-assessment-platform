"""The public sample interview: a fictional candidate run through the real pipeline.

Only the model's output is scripted: the questions, the interviewer's decisions and
each answer's analysis are written here. Everything the product derives from them
(the evaluation, the knowledge state, resume claim verification, the scores and the
template narrative) comes from the same code a real interview uses. No model is
called and nothing touches the database.

    python -m app.services.sample_interview

rewrites the fixture the /sample page renders. A test rebuilds it and fails if the
stored file no longer matches, so a change to the pipeline can't silently leave the
sample describing behaviour the product no longer has.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from app.ai.assessment.generator import FinalAssessmentGenerator
from app.ai.llm.client import LLMClient
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.answer import AnswerAnalysis, ConceptEvidence, ResumeClaimRelationship
from app.schemas.interview_decision import InterviewDecision
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateIdentity, CandidateProfile, Claim, Experience, Skill
from app.services.interview.turn_service import InterviewTurnService

FIXTURE_PATH = (
    Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "sample" / "sample-interview.json"
)

INTERVIEW_ID = "sample-interview"
OBJECTIVE = "Backend engineer"
STARTED_AT = datetime(2026, 1, 15, 10, 0, tzinfo=timezone.utc)

CACHE_CLAIM = "Reduced p95 API latency by 40% with a Redis cache"
BILLING_CLAIM = "Designed PostgreSQL transactions for the billing service"
PIPELINE_CLAIM = "Built an event-driven order pipeline"
KUBERNETES_CLAIM = "Kubernetes"


def sample_profile() -> CandidateProfile:
    """Jordan Example: invented for this sample. Any resemblance to a real person is accidental."""
    return CandidateProfile(
        identity=CandidateIdentity(full_name="Jordan Example (fictional)"),
        professional_summary="Backend engineer working on payments and order processing.",
        skills=[Skill(name="Python"), Skill(name="PostgreSQL"), Skill(name="Redis"), Skill(name="Kubernetes")],
        experience=[
            Experience(
                company="Example Payments Ltd (fictional)",
                position="Backend Engineer",
                start_date="Jan 2022",
                end_date="Dec 2025",
                description="Billing and order services in Python and PostgreSQL.",
            )
        ],
        claims=[
            Claim(
                claim_id="sample-claim-cache",
                claim_text=CACHE_CLAIM,
                category="quantitative",
                context="Backend Engineer, Example Payments Ltd",
                resume_evidence="Reduced p95 API latency by 40% by introducing a Redis read-through cache.",
            ),
            Claim(
                claim_id="sample-claim-billing",
                claim_text=BILLING_CLAIM,
                category="technical",
                context="Backend Engineer, Example Payments Ltd",
                resume_evidence="Designed PostgreSQL schemas and transactions for the billing service.",
            ),
            Claim(
                claim_id="sample-claim-pipeline",
                claim_text=PIPELINE_CLAIM,
                category="technical",
                context="Backend Engineer, Example Payments Ltd",
                resume_evidence="Built an event-driven order pipeline handling 2,000 orders a minute.",
            ),
            Claim(
                claim_id="sample-claim-kubernetes",
                claim_text=KUBERNETES_CLAIM,
                category="technical",
                context="Skills",
                resume_evidence="Skills: Python, PostgreSQL, Redis, Kubernetes.",
            ),
        ],
    )


def _question(text: str, concept: str, intent: str) -> GeneratedQuestion:
    return GeneratedQuestion(
        question=text,
        target_concept=concept,
        difficulty="medium",
        intent=intent,
        evaluation_focus=[concept],
    )


QUESTIONS = [
    _question(
        "Your resume says a Redis cache cut p95 latency by 40%. How did you design that cache, and how did "
        "you know the 40% came from it?",
        "caching",
        "INVESTIGATE_CLAIM",
    ),
    _question(
        "When an order or price changes, how does the cache stop serving the old value?",
        "cache invalidation",
        "DEEPEN",
    ),
    _question(
        "In the billing service, what isolation level did your PostgreSQL transactions run at, and what can "
        "go wrong at that level when two payments touch the same account?",
        "transaction isolation",
        "INVESTIGATE_CLAIM",
    ),
    _question(
        "Are you sure that is the default? Think about two transactions that read the same balance, then "
        "both write it.",
        "transaction isolation",
        "CHALLENGE",
    ),
    _question(
        "The order pipeline can receive the same event twice. How would you make processing an order "
        "idempotent?",
        "idempotency",
        "INVESTIGATE_CLAIM",
    ),
]

ANSWERS = [
    (
        "It was a read-through cache in front of the product and pricing endpoints. Keys were the endpoint "
        "plus normalised query parameters, values had a 5-minute TTL with jitter so they didn't all expire "
        "at once, and on a miss one request rebuilt the value while the others waited on a short lock. We "
        "measured p95 for two weeks before and after with the same load test and production traces; the "
        "endpoints behind the cache went from about 220 ms to about 130 ms, which is where the 40% figure "
        "comes from."
    ),
    (
        "We made sure the cache stayed fresh. If something changed it would update fairly quickly, and the "
        "TTL handled most of it, so it wasn't really a problem in practice."
    ),
    (
        "PostgreSQL uses Serializable by default, so concurrent payments can't cause anomalies. We didn't "
        "need to think about it much."
    ),
    (
        "No, I had that wrong. The default is Read Committed. Each statement sees data committed before it "
        "started, so two transactions can both read the same balance and the second write overwrites the "
        "first: a lost update. In the billing service we avoided that with SELECT ... FOR UPDATE on the "
        "account row, or an atomic UPDATE balance = balance - amount with a check, and we used Serializable "
        "with retries only for the end-of-day reconciliation."
    ),
    (
        "Every event carries an idempotency key from the producer. The consumer inserts that key into a "
        "processed_events table with a unique constraint in the same transaction as the order change, so a "
        "duplicate fails the insert and is skipped. Outgoing events go through an outbox table written in "
        "that same transaction and published by a separate relay, so we never publish an event for a change "
        "that rolled back. Side effects like charging a card also pass the key to the payment provider, "
        "which deduplicates on its side."
    ),
]


def _analysis(**fields) -> AnswerAnalysis:
    defaults = dict(
        missing_concepts=[],
        incorrect_concepts=[],
        unsupported_claims=[],
        resume_claim_relationships=[],
        recommended_actions=[],
        concept_evidence=[],
        evidence=[],
    )
    defaults.update(fields)
    return AnswerAnalysis(**defaults)


ANALYSES = [
    # 1. Strong: specific design and a measured result behind the claim.
    _analysis(
        technical_correctness="correct",
        demonstrated_concepts=["caching", "cache stampede protection", "performance measurement"],
        reasoning_quality="strong",
        answer_relevance="high",
        technical_depth="deep",
        completeness="complete",
        resume_claim_relationships=[
            ResumeClaimRelationship(
                claim_text=CACHE_CLAIM,
                relationship="supports",
                evidence="the endpoints behind the cache went from about 220 ms to about 130 ms",
            )
        ],
        recommended_actions=["probe_deeper"],
        concept_evidence=[
            ConceptEvidence(concept="caching", evidence=["read-through cache with a 5-minute TTL and jitter"]),
            ConceptEvidence(
                concept="cache stampede protection",
                evidence=["on a miss one request rebuilt the value while the others waited on a short lock"],
            ),
            ConceptEvidence(
                concept="performance measurement",
                evidence=["measured p95 for two weeks before and after with the same load test"],
            ),
        ],
        evidence=["Explains the key design, TTL jitter and stampede lock, and how the 40% was measured."],
    ),
    # 2. Vague: no mechanism named.
    _analysis(
        technical_correctness="unknown",
        demonstrated_concepts=[],
        missing_concepts=["cache invalidation"],
        reasoning_quality="weak",
        answer_relevance="medium",
        technical_depth="shallow",
        completeness="vague",
        recommended_actions=["clarify"],
        concept_evidence=[
            ConceptEvidence(
                concept="cache invalidation",
                evidence=["\"We made sure the cache stayed fresh\" names no invalidation mechanism"],
            )
        ],
        evidence=["Says the cache stayed fresh without saying how; relies on the TTL."],
    ),
    # 3. Wrong: misstates PostgreSQL's default isolation level.
    _analysis(
        technical_correctness="incorrect",
        demonstrated_concepts=[],
        incorrect_concepts=["transaction isolation"],
        reasoning_quality="weak",
        answer_relevance="high",
        technical_depth="shallow",
        completeness="incomplete",
        resume_claim_relationships=[
            ResumeClaimRelationship(
                claim_text=BILLING_CLAIM,
                relationship="contradicts",
                evidence="PostgreSQL uses Serializable by default, so concurrent payments can't cause anomalies",
            )
        ],
        recommended_actions=["challenge"],
        concept_evidence=[
            ConceptEvidence(
                concept="transaction isolation",
                evidence=["states the default is Serializable; PostgreSQL's default is Read Committed"],
            )
        ],
        evidence=["States Serializable is the default and that no anomalies are possible."],
    ),
    # 4. Corrected: the follow-up gets it right, with the fix used in practice.
    _analysis(
        technical_correctness="correct",
        demonstrated_concepts=["transaction isolation", "row locking"],
        reasoning_quality="strong",
        answer_relevance="high",
        technical_depth="moderate",
        completeness="complete",
        resume_claim_relationships=[
            ResumeClaimRelationship(
                claim_text=BILLING_CLAIM,
                relationship="supports",
                evidence="we avoided that with SELECT ... FOR UPDATE on the account row",
            )
        ],
        recommended_actions=["change_topic"],
        concept_evidence=[
            ConceptEvidence(
                concept="transaction isolation",
                evidence=["The default is Read Committed", "the second write overwrites the first: a lost update"],
            ),
            ConceptEvidence(concept="row locking", evidence=["SELECT ... FOR UPDATE on the account row"]),
        ],
        evidence=["Corrects the default to Read Committed and explains the lost update and its fix."],
    ),
    # 5. Deep: a complete, layered design.
    _analysis(
        technical_correctness="correct",
        demonstrated_concepts=["idempotency", "transactional outbox", "unique constraints"],
        reasoning_quality="strong",
        answer_relevance="high",
        technical_depth="deep",
        completeness="complete",
        resume_claim_relationships=[
            ResumeClaimRelationship(
                claim_text=PIPELINE_CLAIM,
                relationship="supports",
                evidence="Outgoing events go through an outbox table written in that same transaction",
            )
        ],
        recommended_actions=["conclude_topic"],
        concept_evidence=[
            ConceptEvidence(
                concept="idempotency",
                evidence=["inserts that key into a processed_events table with a unique constraint"],
            ),
            ConceptEvidence(
                concept="transactional outbox",
                evidence=["an outbox table written in that same transaction and published by a separate relay"],
            ),
            ConceptEvidence(concept="unique constraints", evidence=["a duplicate fails the insert and is skipped"]),
        ],
        evidence=["Combines idempotency keys, a unique constraint, an outbox and provider-side deduplication."],
    ),
]


def _decision(action: str, concept: str, reasoning: str, claim: str | None = None) -> InterviewDecision:
    return InterviewDecision(
        action=action,
        target_concept=concept,
        reasoning=reasoning,
        reasoning_evidence=[],
        difficulty_direction="maintain",
        resume_claim_to_investigate=claim,
        confidence="medium",
    )


DECISIONS = [
    _decision("DEEPEN", "cache invalidation", "The design is clear; invalidation wasn't covered."),
    _decision(
        "INVESTIGATE_CLAIM", "transaction isolation", "The billing claim hasn't been tested yet.", BILLING_CLAIM
    ),
    _decision("CHALLENGE", "transaction isolation", "The stated default isolation level is wrong."),
    _decision(
        "INVESTIGATE_CLAIM", "idempotency", "The order pipeline claim hasn't been tested yet.", PIPELINE_CLAIM
    ),
]


class _TemplateNarrativeGenerator(FinalAssessmentGenerator):
    """The real generator with the model call removed: always the template narrative."""

    def __init__(self) -> None:
        self.llm_client = None
        self.narrative_timeout_seconds = 0

    def _request_narrative(self, prompt: str):  # noqa: ARG002 - never asks the model
        return None


def _timestamp(minutes: int) -> str:
    return (STARTED_AT + timedelta(minutes=minutes)).isoformat().replace("+00:00", "Z")


def build_sample() -> dict:
    """Run the scripted interview through the pipeline and return the page's data."""
    questions = iter(QUESTIONS)
    analyses = iter(ANALYSES)
    decisions = iter(DECISIONS)

    # No component may reach a model: their clients are never constructed.
    with patch.object(LLMClient, "__init__", lambda self: None):
        service = InterviewTurnService(
            interview_id=INTERVIEW_ID,
            interview_objective=OBJECTIVE,
            candidate_profile=sample_profile(),
            difficulty="medium",
        )
    service.question_generator.generate_question = lambda **_kwargs: next(questions)
    service.answer_analyzer.analyze_answer = lambda **_kwargs: next(analyses)
    service.brain.reasoning_engine.decide_next_action = lambda *_args, **_kwargs: next(decisions)

    turns = []
    service.start_interview()
    # The scripted opening asks about the cache claim directly, so its answer tests it.
    asked = service.current_question.model_copy(update={"resume_claim_id": "sample-claim-cache"})
    service.current_question = asked
    service.asked_questions[-1] = asked
    for index, answer in enumerate(ANSWERS):
        final = index == len(ANSWERS) - 1
        next_question = service.submit_answer(answer, final=final)
        turns.append(
            {
                "id": f"sample-turn-{index + 1}",
                "turn_number": index + 1,
                "question": asked.model_dump(mode="json"),
                "answer": answer,
                "answer_analysis": service.last_answer_analysis.model_dump(mode="json"),
                "evaluation": service.last_evaluation.model_dump(mode="json"),
                "created_at": _timestamp(index * 4),
            }
        )
        if next_question is not None:
            asked = next_question

    assessment = _TemplateNarrativeGenerator().generate(
        interview_id=INTERVIEW_ID,
        objective=OBJECTIVE,
        evaluations=_evaluations(turns),
        knowledge_state=service.knowledge_state,
    )
    assessment.created_at = STARTED_AT + timedelta(minutes=len(ANSWERS) * 4)

    profile = sample_profile()
    return {
        "fictional": True,
        "candidate": {
            "name": profile.identity.full_name,
            "headline": "Backend Engineer, about 4 years (fictional)",
            "claims": [claim.claim_text for claim in profile.claims],
        },
        "interview": {
            "interview_id": INTERVIEW_ID,
            "candidate_id": "sample-candidate",
            "resume_id": None,
            "objective": OBJECTIVE,
            "difficulty": service.difficulty,
            "status": "completed",
            "current_question": None,
            "knowledge_state": service.knowledge_state.model_dump(mode="json"),
            "turns": turns,
            # The product default, not this environment's setting, so the fixture is stable.
            "max_answers": 10,
        },
        "assessment": json.loads(assessment.model_dump_json()),
    }


def _evaluations(turns: list[dict]) -> list[AnswerEvaluation]:
    return [AnswerEvaluation.model_validate(turn["evaluation"]) for turn in turns]


def render_fixture(data: dict) -> str:
    return json.dumps(data, indent=2, ensure_ascii=False, sort_keys=False) + "\n"


def main() -> None:
    FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE_PATH.write_text(render_fixture(build_sample()), encoding="utf-8", newline="\n")
    print(f"Wrote {FIXTURE_PATH}")


if __name__ == "__main__":
    main()
