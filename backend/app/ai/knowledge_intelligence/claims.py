"""When an answer can say anything about a resume claim.

Only a statement that conflicts with a claim contradicts it. A vague or off-topic
answer neither supports nor contradicts anything: whatever relationship the model
gave it, the claim is recorded as not verified by that answer, so it cannot lower
(or raise) the claim's standing. Support has to be shown: a "supports" link that
quotes no evidence is not verified either.
"""

from __future__ import annotations

from app.schemas.answer import AnswerAnalysis

NOT_VERIFIED = "not_verified"
_DECISIVE = {"supports", "contradicts"}


def is_inconclusive(analysis: AnswerAnalysis) -> bool:
    """A vague or off-topic answer: too little was said to verify any claim."""
    return (
        analysis.completeness.strip().lower() == "vague"
        or analysis.answer_relevance.strip().lower() == "off_topic"
    )


def _not_verified(item, inconclusive: bool) -> bool:
    relationship = item.relationship.strip().lower()
    if inconclusive:
        return relationship in _DECISIVE
    return relationship == "supports" and not (item.evidence or "").strip()


def reconcile_claim_relationships(analysis: AnswerAnalysis) -> AnswerAnalysis:
    """Turn unfounded supports/contradicts links into not verified.

    A vague or off-topic answer's supports/contradicts, and any supports that quotes
    no evidence, become not verified.
    """
    inconclusive = is_inconclusive(analysis)
    items = analysis.resume_claim_relationships
    if not any(_not_verified(item, inconclusive) for item in items):
        return analysis
    relationships = [
        item.model_copy(update={"relationship": NOT_VERIFIED}) if _not_verified(item, inconclusive) else item
        for item in items
    ]
    return analysis.model_copy(update={"resume_claim_relationships": relationships})
