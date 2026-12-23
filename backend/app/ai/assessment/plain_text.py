"""Keep internal field names out of the text a candidate reads.

The report's strengths, areas to improve and summary are written for people. Text such
as "status=uncertain, confidence=low" or "partially_correct" is how the system stores
its evidence, never how it describes it, so any sentence carrying it is dropped.
"""

from __future__ import annotations

import re

_FIELD_NAMES = (
    r"latest\s+status|status|confidence|relationship|completeness|answer_relevance|relevance"
    r"|technical_correctness|reasoning_quality|technical_depth|claim_id|resume_claim_id"
    r"|target_concept|evaluation_focus"
)
# "name=value" with a word value, or a known field name used as a label ("status: uncertain").
# "k=5" or "batch_size=32" in a strength about code is left alone.
_KEY_VALUE = re.compile(r"\b[A-Za-z_]{3,}\s*=\s*[A-Za-z]")
_FIELD_LABEL = re.compile(rf"\b(?:{_FIELD_NAMES})\s*:", re.IGNORECASE)
# Stored values and action names that only make sense inside the system.
_INTERNAL_TOKENS = re.compile(
    r"\b(?:off_topic|partially_correct|not_verified|general_response"
    r"|DEEPEN|CLARIFY|CHALLENGE|INCREASE_DIFFICULTY|DECREASE_DIFFICULTY|INVESTIGATE_CLAIM"
    r"|EXPLORE_RELATED_CONCEPT|CHANGE_TOPIC|CONCLUDE_TOPIC)\b"
)
_SNAKE_NAME = re.compile(r"^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$")
_CONCEPT_NAMES = {"general_response": "General answer quality"}


def has_internal_fields(text: str) -> bool:
    """Whether the text shows a stored field or value instead of a plain sentence."""
    return bool(_KEY_VALUE.search(text) or _FIELD_LABEL.search(text) or _INTERNAL_TOKENS.search(text))


def plain_items(items: list[str]) -> list[str]:
    """The non-empty items written as plain sentences, each once, in order."""
    kept = [item.strip() for item in items if item.strip() and not has_internal_fields(item)]
    return list(dict.fromkeys(kept))


def readable_concept(name: str) -> str:
    """A concept name as a person would write it: "general_response" -> "General answer quality"."""
    name = name.strip()
    if name in _CONCEPT_NAMES:
        return _CONCEPT_NAMES[name]
    if _SNAKE_NAME.match(name):
        return name.replace("_", " ")
    return name
