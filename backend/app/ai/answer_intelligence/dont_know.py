"""Answers where the candidate says they don't know.

Saying "I don't know" is an honest answer, not a vague one. The interview treats it
as incomplete, never calls it vague, and moves on to a different topic rather than
pressing on the same one.
"""

from __future__ import annotations

import re

from app.schemas.answer import AnswerAnalysis

# Longer than this, the answer says more than "I don't know" and is judged as usual.
MAX_DONT_KNOW_WORDS = 30
# "Not sure" alone often hedges a real attempt, so it counts only in a very short answer.
MAX_NOT_SURE_WORDS = 8
_WHOLE_ANSWERS = {"pass", "skip", "idk", "dunno", "no idea", "not sure", "no clue", "i don't know", "i dont know"}

_PHRASES = re.compile(
    r"\b("
    r"i\s+(?:really\s+)?(?:do\s+not|don'?t|dont)\s+(?:really\s+)?know"
    r"|i\s+(?:do\s+not|don'?t|dont)\s+(?:have\s+any\s+idea|have\s+an\s+idea|remember|recall)"
    r"|(?:i\s+have\s+)?no\s+idea"
    r"|i\s+(?:can'?t|cannot)\s+(?:remember|recall|answer|say)"
    r"|(?:i\s+)?(?:have\s+not|haven'?t)\s+(?:worked\s+(?:on|with)|used|learned|learnt|studied|done)"
    r"|i\s+(?:have\s+)?never\s+(?:worked\s+(?:on|with)|used|learned|learnt|studied|done)"
    r"|(?:i\s+have\s+)?no\s+(?:experience|knowledge)\s+(?:with|of|in|about)"
    r"|(?:i'?m|i\s+am)\s+not\s+familiar"
    r"|no\s+clue"
    r")\b",
    re.IGNORECASE,
)
_NOT_SURE = re.compile(r"\bnot\s+(?:really\s+)?sure\b", re.IGNORECASE)
_VAGUE_WORD = re.compile(r"\bvague(ly)?\b", re.IGNORECASE)


def _normalise(answer: str) -> str:
    return re.sub(r"\s+", " ", answer.replace("’", "'").replace("‘", "'")).strip()


def says_dont_know(answer: str) -> bool:
    """A short answer in which the candidate says they don't know."""
    text = _normalise(answer or "")
    if not text:
        return False
    if text.lower().strip(" .!?") in _WHOLE_ANSWERS:
        return True
    words = len(text.split())
    if words > MAX_DONT_KNOW_WORDS:
        return False
    return bool(_PHRASES.search(text)) or (words <= MAX_NOT_SURE_WORDS and bool(_NOT_SURE.search(text)))


def is_dont_know(answer: str, analysis: AnswerAnalysis | None = None) -> bool:
    """The candidate said they don't know, and the answer showed nothing else.

    An answer that still demonstrated a concept ("I don't know the exact figure, but
    we used...") is a real attempt and is judged as usual.
    """
    if not says_dont_know(answer):
        return False
    return analysis is None or not analysis.demonstrated_concepts


def _not_vague(text: str) -> str:
    return _VAGUE_WORD.sub(lambda match: "incomplete" if not match.group(1) else "only partly", text)


def as_dont_know(analysis: AnswerAnalysis) -> AnswerAnalysis:
    """The analysis of an "I don't know" answer: incomplete, and never described as vague."""
    concept_evidence = [
        entry.model_copy(update={"evidence": [_not_vague(item) for item in entry.evidence]})
        for entry in analysis.concept_evidence
    ]
    relationships = [
        item.model_copy(update={"evidence": _not_vague(item.evidence) if item.evidence else item.evidence})
        for item in analysis.resume_claim_relationships
    ]
    return analysis.model_copy(
        update={
            "completeness": "incomplete",
            "evidence": [_not_vague(item) for item in analysis.evidence],
            "recommended_actions": [_not_vague(item) for item in analysis.recommended_actions],
            "concept_evidence": concept_evidence,
            "resume_claim_relationships": relationships,
        }
    )
