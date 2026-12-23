"""Evaluation engine for converting answer analysis into evidence-based signals."""

from typing import Any

from app.schemas.answer import AnswerAnalysis
from app.schemas.evaluation import AnswerEvaluation


class AnswerEvaluator:
    """Convert answer intelligence output into structured, evidence-based evaluations."""

    @staticmethod
    def _map_technical_correctness(value: str) -> str:
        mapping = {
            "correct": "strong",
            "partially_correct": "moderate",
            "incorrect": "weak",
            "unknown": "partial",
        }
        return mapping.get(value, "partial")

    @staticmethod
    def _map_reasoning_quality(value: str) -> str:
        mapping = {
            "strong": "strong",
            "adequate": "moderate",
            "weak": "weak",
            "unclear": "limited",
        }
        return mapping.get(value, "limited")

    @staticmethod
    def _map_depth(value: str) -> str:
        mapping = {
            "deep": "deep",
            "moderate": "moderate",
            "shallow": "shallow",
            "insufficient": "limited",
        }
        return mapping.get(value, "limited")

    @staticmethod
    def quoted_evidence_count(answer_analysis: AnswerAnalysis) -> int:
        """Distinct non-blank quotes across the answer-level and per-concept evidence."""
        quotes = [item.strip() for item in answer_analysis.evidence]
        for entry in answer_analysis.concept_evidence:
            quotes.extend(item.strip() for item in entry.evidence)
        return len({quote for quote in quotes if quote})

    @staticmethod
    def _confidence_from_analysis(answer_analysis: AnswerAnalysis) -> str:
        """How confidently the answer could be judged, which sets its weight in the scores.

        The weight measures how clear the judgement is, never whether the answer was right,
        so correct and incorrect answers are treated alike:
        - high: the answer was clearly judged correct or incorrect and the analysis quotes at
          least one piece of evidence (however short the answer), or it was judged partially
          correct with three or more quotes;
        - medium: some evidence, or concepts judged right or wrong, but not enough for high;
          an answer whose correctness could not be judged ("unknown") never rises above this;
        - low: nothing in the answer could be judged.

        Quotes are counted once each, from the answer-level evidence and the evidence stored
        under every concept.
        """
        evidence_count = AnswerEvaluator.quoted_evidence_count(answer_analysis)
        correctness = answer_analysis.technical_correctness.strip().lower()
        if correctness in {"correct", "incorrect"} and evidence_count >= 1:
            return "high"
        if correctness == "partially_correct" and evidence_count >= 3:
            return "high"
        if (
            evidence_count >= 1
            or answer_analysis.demonstrated_concepts
            or answer_analysis.incorrect_concepts
        ):
            return "medium"
        return "low"

    def evaluate_answer(
        self,
        question: str,
        answer: str,
        answer_analysis: AnswerAnalysis,
        context: dict[str, Any] | None = None,
    ) -> AnswerEvaluation:
        """Evaluate the evidence available for the current answer without inferring hidden knowledge."""
        technical_correctness = self._map_technical_correctness(
            answer_analysis.technical_correctness
        )
        conceptual_understanding = self._map_reasoning_quality(
            answer_analysis.reasoning_quality
        )
        completeness = answer_analysis.completeness
        technical_depth = self._map_depth(answer_analysis.technical_depth)
        reasoning_quality = self._map_reasoning_quality(answer_analysis.reasoning_quality)
        relevance = answer_analysis.answer_relevance
        application_ability = (
            "strong"
            if answer_analysis.demonstrated_concepts
            and answer_analysis.reasoning_quality
            in {"strong", "adequate"}
            else "limited"
        )

        evidence = list(answer_analysis.evidence) or [
            "No direct evidence was provided in the current answer."
        ]
        gaps = list(answer_analysis.missing_concepts) or [
            "No explicit gaps were identified from the available evidence."
        ]
        strengths = list(answer_analysis.demonstrated_concepts) or [
            "No explicit strengths were identified from the available evidence."
        ]
        unsupported_claims = list(answer_analysis.unsupported_claims)

        uncertainty_notes = [
            "Evaluation is based only on the evidence provided in the current answer."
        ]
        if not answer_analysis.evidence:
            uncertainty_notes.append(
                "Missing evidence is treated as uncertainty, not proof of missing knowledge."
            )
        if answer_analysis.incorrect_concepts:
            uncertainty_notes.append(
                "Some concepts appear incorrect or misunderstood and require follow-up."
            )

        return AnswerEvaluation(
            technical_correctness=technical_correctness,
            conceptual_understanding=conceptual_understanding,
            completeness=completeness,
            technical_depth=technical_depth,
            reasoning_quality=reasoning_quality,
            relevance=relevance,
            application_ability=application_ability,
            confidence=self._confidence_from_analysis(answer_analysis),
            evidence=evidence,
            gaps=gaps,
            strengths=strengths,
            unsupported_claims=unsupported_claims,
            uncertainty_notes=uncertainty_notes,
        )