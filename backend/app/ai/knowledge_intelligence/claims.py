"""When an answer can say anything about a resume claim.

Only a statement that conflicts with a claim contradicts it. A vague or off-topic
answer neither supports nor contradicts anything: whatever relationship the model
gave it, the claim is recorded as not verified by that answer, so it cannot lower
(or raise) the claim's standing.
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


def reconcile_claim_relationships(analysis: AnswerAnalysis) -> AnswerAnalysis:
    """Turn a vague or off-topic answer's supports/contradicts into not verified."""
    if not is_inconclusive(analysis):
        return analysis
    relationships = [
        item.model_copy(update={"relationship": NOT_VERIFIED})
        if item.relationship.strip().lower() in _DECISIVE
        else item
        for item in analysis.resume_claim_relationships
    ]
    return analysis.model_copy(update={"resume_claim_relationships": relationships})
