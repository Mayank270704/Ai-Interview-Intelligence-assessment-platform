"""When an answer can say anything about a resume claim.

Only a statement that conflicts with a claim contradicts it. A vague or off-topic
answer neither supports nor contradicts anything: whatever relationship the model
gave it, the claim is recorded as not verified by that answer, so it cannot lower
(or raise) the claim's standing. Support has to be shown: a "supports" link counts
only with a quote that really is in the answer. Excerpts not found there are
dropped, and with none left the link is not verified.
"""

from __future__ import annotations

import re

from app.schemas.answer import AnswerAnalysis

NOT_VERIFIED = "not_verified"
_DECISIVE = {"supports", "contradicts"}


def is_inconclusive(analysis: AnswerAnalysis) -> bool:
    """A vague or off-topic answer: too little was said to verify any claim."""
    return (
        analysis.completeness.strip().lower() == "vague"
        or analysis.answer_relevance.strip().lower() == "off_topic"
    )


_WORD = re.compile(r"[^\W_]+")
_ELLIPSIS = re.compile(r"\s*(?:\u2026|\.{3})\s*")
# Fewest words an excerpt needs to count as a quotation: one word matches by chance.
MIN_QUOTE_WORDS = 2


def _words(text: str) -> list[re.Match[str]]:
    return list(_WORD.finditer(text))


def _find_in_answer(excerpt: str, answer: str, answer_words: list[re.Match[str]]) -> str | None:
    """The answer's own text for an excerpt found in it word for word, ignoring case,
    spacing, punctuation and quote marks; None when it isn't there."""
    wanted = [word.group().casefold() for word in _words(excerpt)]
    if len(wanted) < MIN_QUOTE_WORDS:
        return None
    have = [word.group().casefold() for word in answer_words]
    for start in range(len(have) - len(wanted) + 1):
        if have[start : start + len(wanted)] == wanted:
            return answer[answer_words[start].start() : answer_words[start + len(wanted) - 1].end()]
    return None


def quote_from_answer(evidence: str | None, answer: str) -> str | None:
    """The parts of evidence that really are in the answer, in the answer's own words.

    Evidence is read as one passage, or as excerpts joined by an ellipsis; excerpts not
    found in the answer are dropped, and the ones found are joined with " \u2026 ". None
    when nothing in it is from the answer.
    """
    if not evidence or not evidence.strip():
        return None
    answer_words = _words(answer)
    whole = _find_in_answer(evidence, answer, answer_words)
    if whole is not None:
        return whole
    found = [_find_in_answer(piece, answer, answer_words) for piece in _ELLIPSIS.split(evidence)]
    kept = [piece for piece in found if piece is not None]
    return " \u2026 ".join(kept) if kept else None


def _not_verified(item, inconclusive: bool) -> bool:
    relationship = item.relationship.strip().lower()
    if inconclusive:
        return relationship in _DECISIVE
    return relationship == "supports" and not (item.evidence or "").strip()


def reconcile_claim_relationships(analysis: AnswerAnalysis, answer: str | None = None) -> AnswerAnalysis:
    """Turn unfounded supports/contradicts links into not verified.

    A vague or off-topic answer's supports/contradicts, and any supports that quotes
    no evidence, become not verified. Given the answer, a supports link keeps only the
    excerpts of its evidence that really are in it (see quote_from_answer), and one
    with none left is not verified.
    """
    if answer is not None:
        analysis = _keep_real_quotes(analysis, answer)
    inconclusive = is_inconclusive(analysis)
    items = analysis.resume_claim_relationships
    if not any(_not_verified(item, inconclusive) for item in items):
        return analysis
    relationships = [
        item.model_copy(update={"relationship": NOT_VERIFIED}) if _not_verified(item, inconclusive) else item
        for item in items
    ]
    return analysis.model_copy(update={"resume_claim_relationships": relationships})


def _keep_real_quotes(analysis: AnswerAnalysis, answer: str) -> AnswerAnalysis:
    """Each supports link's evidence cut to what the answer really says ("" if nothing)."""
    changed = False
    relationships = []
    for item in analysis.resume_claim_relationships:
        if item.relationship.strip().lower() == "supports" and (item.evidence or "").strip():
            quote = quote_from_answer(item.evidence, answer) or ""
            if quote != item.evidence:
                item = item.model_copy(update={"evidence": quote})
                changed = True
        relationships.append(item)
    return analysis.model_copy(update={"resume_claim_relationships": relationships}) if changed else analysis
