"""Fixed rules the interview applies on top of the Interviewer Brain's decision.

The brain chooses the next action from the evidence. These rules only redirect it when
the interview as a whole would otherwise go wrong:

- At most MAX_SAME_TOPIC_RUN questions in a row on one topic.
- After an "I don't know", the next question moves to a different topic.
- Within the first CLAIM_WINDOW questions, at least MIN_CLAIMS_IN_WINDOW resume claims
  are asked about directly, from different projects or roles where the resume has them.
  A claim from a skills list belongs to no project; it counts only when no claim from
  another project is left.

A redirect asks about a resume claim the interview has not asked yet (from a project or
role not yet covered, when there is one), or failing that, a skill, technology or
project from the resume that has not come up.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.ai.knowledge_intelligence.concepts import concept_key
from app.schemas.interview_decision import InterviewDecision
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateProfile, Claim

MAX_SAME_TOPIC_RUN = 2
CLAIM_WINDOW = 5
MIN_CLAIMS_IN_WINDOW = 2
# Actions that by their nature stay on the current topic.
FOLLOW_UP_ACTIONS = frozenset(
    {"DEEPEN", "CLARIFY", "CHALLENGE", "INCREASE_DIFFICULTY", "DECREASE_DIFFICULTY"}
)


@dataclass(frozen=True)
class _Step:
    """What a question (asked or about to be) is about."""

    action: str
    target: str
    claim_id: str | None


def claim_context_key(claim: Claim) -> str:
    """The context a claim was written in; a claim without one stands alone."""
    return concept_key(claim.context or claim.claim_text)


def claim_project_key(claim: Claim, profile: CandidateProfile | None) -> str | None:
    """The resume project or role a claim belongs to, or None (a skills list, say).

    A resume with no projects or roles at all falls back to the claim's own context.
    """
    context = concept_key(claim.context or "")
    if not context or profile is None:
        return None
    for project in profile.projects:
        name = concept_key(project.name or "")
        if name and (name in context or context in name):
            return f"project:{name}"
    for role in profile.experience:
        company = concept_key(role.company or "")
        if company and (company in context or context in company):
            return f"role:{company}"
    if not profile.projects and not profile.experience:
        return f"context:{context}"
    return None


def _claims_by_id(profile: CandidateProfile | None) -> dict[str, Claim]:
    return {claim.identity: claim for claim in (profile.claims if profile else [])}


def _topic_key(step: _Step, claims: dict[str, Claim]) -> str:
    # Each resume claim is its own topic, even when two come from the same project.
    claim = claims.get(step.claim_id) if step.claim_id else None
    return f"claim:{concept_key(claim.claim_text)}" if claim is not None else concept_key(step.target)


def _continues(previous: _Step, current: _Step, claims: dict[str, Claim]) -> bool:
    """Whether the current question stays on the previous question's topic."""
    if current.action in FOLLOW_UP_ACTIONS:
        return True
    return _topic_key(previous, claims) == _topic_key(current, claims)


def _question_step(question: GeneratedQuestion) -> _Step:
    return _Step(question.intent, question.target_concept, question.resume_claim_id)


def question_topic(question: GeneratedQuestion, profile: CandidateProfile | None) -> str:
    """The topic a question was on: its claim's project or role, or its target concept."""
    claim = _claims_by_id(profile).get(question.resume_claim_id or "")
    if claim is not None:
        return claim.context or claim.claim_text
    return question.target_concept


def decision_step(decision: InterviewDecision) -> _Step:
    """What the decided question will be about."""
    target = decision.target_concept
    if decision.action in {"CHANGE_TOPIC", "EXPLORE_RELATED_CONCEPT"} and decision.next_topic:
        target = decision.next_topic
    claim_id = decision.resume_claim_id if decision.action == "INVESTIGATE_CLAIM" else None
    return _Step(decision.action, target, claim_id)


def topic_run(asked: list[GeneratedQuestion], profile: CandidateProfile | None) -> int:
    """How many of the latest questions in a row were on the same topic."""
    if not asked:
        return 0
    claims = _claims_by_id(profile)
    run = 1
    for index in range(len(asked) - 1, 0, -1):
        if not _continues(_question_step(asked[index - 1]), _question_step(asked[index]), claims):
            break
        run += 1
    return run


def stays_on_topic(
    asked: list[GeneratedQuestion], decision: InterviewDecision, profile: CandidateProfile | None
) -> bool:
    """Whether the decided question continues the last asked question's topic."""
    if not asked:
        return False
    return _continues(_question_step(asked[-1]), decision_step(decision), _claims_by_id(profile))


def asked_claim_ids(asked: list[GeneratedQuestion]) -> list[str]:
    """Claims the interview asked about directly, in order, each once."""
    return list(dict.fromkeys(question.resume_claim_id for question in asked if question.resume_claim_id))


def claims_still_needed(asked: list[GeneratedQuestion], profile: CandidateProfile | None) -> int:
    """How many more directly asked claims the first CLAIM_WINDOW questions need."""
    if profile is None or not profile.claims or len(asked) >= CLAIM_WINDOW:
        return 0
    claims = _claims_by_id(profile)
    in_window = [claims[claim_id] for claim_id in asked_claim_ids(asked[:CLAIM_WINDOW]) if claim_id in claims]
    projects = {key for key in (claim_project_key(claim, profile) for claim in in_window) if key}
    asked_ids = {claim.identity for claim in in_window}
    unasked = [claim for claim in profile.claims if claim.identity not in asked_ids]
    if _new_project_claims(unasked, projects, profile):
        covered = len(projects)
    else:
        # No other project is left to ask about: any distinct claim counts.
        covered = len(asked_ids)
    return min(max(0, MIN_CLAIMS_IN_WINDOW - covered), len(unasked))


def _new_project_claims(
    candidates: list[Claim], covered: set[str], profile: CandidateProfile | None
) -> list[Claim]:
    return [
        claim
        for claim in candidates
        if (key := claim_project_key(claim, profile)) is not None and key not in covered
    ]


def _covered_projects(asked_ids: list[str], claims: dict[str, Claim], profile: CandidateProfile | None) -> set[str]:
    keys = (claim_project_key(claims[claim_id], profile) for claim_id in asked_ids if claim_id in claims)
    return {key for key in keys if key}


def counts_toward_claims(
    decision: InterviewDecision, asked: list[GeneratedQuestion], profile: CandidateProfile | None
) -> bool:
    """Whether the decided question asks a new claim from a project or role not yet covered."""
    claims = _claims_by_id(profile)
    claim = claims.get(decision.resume_claim_id or "") if decision.action == "INVESTIGATE_CLAIM" else None
    if claim is None:
        return False
    asked_ids = asked_claim_ids(asked)
    if claim.identity in asked_ids:
        return False
    covered = _covered_projects(asked_ids, claims, profile)
    key = claim_project_key(claim, profile)
    if key is not None and key not in covered:
        return True
    # No claim from a new project is left: any new claim counts.
    unasked = [other for other in profile.claims if other.identity not in asked_ids]
    return not _new_project_claims(unasked, covered, profile)


def next_claim(
    asked: list[GeneratedQuestion],
    profile: CandidateProfile | None,
    avoid_topic: str,
    skip_ids: set[str] | frozenset[str] = frozenset(),
) -> Claim | None:
    """The next resume claim to ask about directly.

    Prefers a claim from a project or role no question has covered, then any claim not
    yet asked; never one on the topic being left.
    """
    if profile is None:
        return None
    claims = _claims_by_id(profile)
    asked_ids = asked_claim_ids(asked)
    covered = _covered_projects(asked_ids, claims, profile)
    avoid = concept_key(avoid_topic)
    candidates = [
        claim
        for claim in profile.claims
        if claim.identity not in asked_ids
        and claim.identity not in skip_ids
        and claim_context_key(claim) != avoid
    ]
    fresh = _new_project_claims(candidates, covered, profile)
    return (fresh or candidates or [None])[0]


def next_topic(
    asked: list[GeneratedQuestion],
    profile: CandidateProfile | None,
    avoid_topic: str,
    explored: set[str] | frozenset[str] = frozenset(),
    discussed: str = "",
) -> str | None:
    """A skill, technology or project from the resume that the interview hasn't covered.

    A name already said in an earlier question or answer (discussed) is skipped, so
    the new topic really is new.
    """
    if profile is None:
        return None
    used = {concept_key(question.target_concept) for question in asked}
    used.update(concept_key(item) for item in explored)
    used.add(concept_key(avoid_topic))
    said = f" {concept_key(discussed)} "
    names = [
        *(project.name for project in profile.projects),
        *(skill.name for skill in profile.skills),
        *(technology.name for technology in profile.technologies),
    ]
    fresh = [name.strip() for name in names if name and name.strip() and concept_key(name) not in used]
    unsaid = [name for name in fresh if f" {concept_key(name)} " not in said]
    return (unsaid or fresh or [None])[0]


_STOP_WORDS = frozenset(
    "the a an of on in for with and to from using used use built build my your our over by at as into "
    "via was were is are it its this that their his her".split()
)
# Share of a claim's content words a question must contain to name the claim directly.
NAMED_CLAIM_COVERAGE = 0.75


def _content_words(text: str) -> set[str]:
    """Words that carry meaning, cut to a common stem ("chunked", "chunking" -> "chunk")."""
    words = re.findall(r"[a-z0-9]+", text.lower())
    return {word[:5] for word in words if word not in _STOP_WORDS and (len(word) >= 3 or word.isdigit())}


def claims_named_in(question: str, profile: CandidateProfile | None, exclude: str | None = None) -> list[str]:
    """Ids of the resume claims a question's text asks about directly.

    A claim counts when the question contains at least NAMED_CLAIM_COVERAGE of its
    content words, and at least two of them: "how you chunked the 300 pages of PDF
    notes" names "Chunked 300 pages of PDF notes".
    """
    if profile is None:
        return []
    asked = _content_words(question)
    named = []
    for claim in profile.claims:
        words = _content_words(claim.claim_text)
        if claim.identity == exclude or len(words) < 2:
            continue
        if len(words & asked) >= 2 and len(words & asked) / len(words) >= NAMED_CLAIM_COVERAGE:
            named.append(claim.identity)
    return named


def opening_claim(profile: CandidateProfile | None) -> Claim | None:
    """The claim the first question asks about: the first one from a project or role."""
    if profile is None or not profile.claims:
        return None
    return next(
        (claim for claim in profile.claims if claim_project_key(claim, profile) is not None),
        profile.claims[0],
    )


def claim_decision(claim: Claim, reasoning: str, direction: str = "maintain") -> InterviewDecision:
    """A decision to ask about one resume claim directly."""
    return InterviewDecision(
        action="INVESTIGATE_CLAIM",
        target_concept=claim.context or claim.claim_text,
        reasoning=reasoning,
        reasoning_evidence=[claim.resume_evidence] if claim.resume_evidence else [],
        difficulty_direction=direction,
        resume_claim_to_investigate=claim.claim_text,
        resume_claim_id=claim.identity,
        should_probe_further=True,
        confidence="high",
    )


def topic_decision(topic: str, reasoning: str, direction: str = "maintain") -> InterviewDecision:
    """A decision to move on to a different topic."""
    return InterviewDecision(
        action="CHANGE_TOPIC",
        target_concept=topic,
        reasoning=reasoning,
        reasoning_evidence=[],
        difficulty_direction=direction,
        next_topic=topic,
        should_probe_further=True,
        confidence="high",
    )
