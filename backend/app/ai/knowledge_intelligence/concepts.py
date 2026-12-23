"""Concept-name identity shared by answer analysis, the knowledge state, and the assessment.

Deciding that two differently worded concepts mean the same thing is the answer
analyser's job: it is given the names already tracked and told to reuse one only
when the meaning is the same. The code here never infers meaning. It only treats
spellings of one name as the same name -- case, spacing, underscores and
punctuation -- so "Request-Timeouts" and "request timeouts" are one concept while
"connection pooling" and "connection timeouts" stay two.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from app.schemas.answer import AnswerAnalysis, ConceptEvidence

# Everything except letters, digits, "+" and "#" separates words, so "C++" and "C#"
# keep their identity instead of both collapsing to "c".
_SEPARATORS = re.compile(r"[^\w+#]|_")


def concept_key(name: str) -> str:
    """The spelling-insensitive identity of a concept name."""
    key = " ".join(_SEPARATORS.sub(" ", name.casefold()).split())
    return key or name.strip().casefold()


def reconcile_analysis_concepts(
    analysis: AnswerAnalysis,
    known_concepts: Iterable[str] = (),
) -> AnswerAnalysis:
    """Return the analysis with its concept lists made consistent.

    - A concept spelled like an already tracked one takes the tracked name.
    - Each list holds a concept once.
    - A concept the same answer demonstrated or got wrong is not also missing:
      the answer covered it, whatever words it used.
    - Per-concept evidence follows the same names, so none of it is lost.
    """
    canonical: dict[str, str] = {}
    for name in known_concepts:
        stripped = name.strip()
        if stripped:
            canonical.setdefault(concept_key(stripped), stripped)

    def canon(name: str) -> str | None:
        stripped = name.strip()
        if not stripped:
            return None
        return canonical.setdefault(concept_key(stripped), stripped)

    def canon_list(names: Iterable[str], exclude: set[str] | None = None) -> tuple[list[str], set[str]]:
        result: list[str] = []
        keys: set[str] = set()
        for name in names:
            resolved = canon(name)
            if resolved is None:
                continue
            key = concept_key(resolved)
            if key in keys or (exclude and key in exclude):
                continue
            keys.add(key)
            result.append(resolved)
        return result, keys

    demonstrated, demonstrated_keys = canon_list(analysis.demonstrated_concepts)
    incorrect, incorrect_keys = canon_list(analysis.incorrect_concepts)
    missing, _ = canon_list(analysis.missing_concepts, exclude=demonstrated_keys | incorrect_keys)

    grouped: dict[str, ConceptEvidence] = {}
    for entry in analysis.concept_evidence:
        resolved = canon(entry.concept)
        if resolved is None:
            continue
        key = concept_key(resolved)
        if key not in grouped:
            grouped[key] = ConceptEvidence(concept=resolved, evidence=[])
        merged = grouped[key].evidence
        merged.extend(item for item in entry.evidence if item.strip() and item not in merged)

    return analysis.model_copy(
        update={
            "demonstrated_concepts": demonstrated,
            "incorrect_concepts": incorrect,
            "missing_concepts": missing,
            "concept_evidence": list(grouped.values()),
        }
    )
