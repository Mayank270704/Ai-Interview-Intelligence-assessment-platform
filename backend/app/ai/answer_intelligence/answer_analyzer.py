"""Answer analysis service for structured interview assessment."""

import json
from typing import Any

from app.ai.knowledge_intelligence.claims import reconcile_claim_relationships
from app.ai.knowledge_intelligence.concepts import reconcile_analysis_concepts
from app.ai.llm.client import LLMClient
from app.ai.llm.untrusted import UNTRUSTED_DATA_RULE, untrusted
from app.core.exceptions import UsageRefusal
from app.schemas.answer import AnswerAnalysis
from app.schemas.resume import CandidateProfile


class AnswerAnalyzer:
    """Analyze a candidate answer against a question and candidate profile."""

    def __init__(self):
        """Initialize the analyzer with the configured LLM client."""
        self.llm_client = LLMClient()

    @staticmethod
    def _build_candidate_summary(candidate_profile: CandidateProfile | None) -> str:
        """Create a concise, evidence-based summary from the candidate profile."""
        if candidate_profile is None:
            return "No candidate profile provided."

        identity = getattr(candidate_profile, "identity", None)
        parts: list[str] = []

        if identity and identity.full_name:
            parts.append(f"Candidate: {identity.full_name}")
        if identity and identity.location:
            parts.append(f"Location: {identity.location}")
        if candidate_profile.professional_summary:
            parts.append(f"Summary: {candidate_profile.professional_summary}")

        skills = [skill.name for skill in candidate_profile.skills[:10]]
        if skills:
            parts.append(f"Skills: {', '.join(skills)}")

        technologies = [tech.name for tech in candidate_profile.technologies[:10]]
        if technologies:
            parts.append(f"Technologies: {', '.join(technologies)}")

        claims = [claim.claim_text for claim in candidate_profile.claims[:5]]
        if claims:
            parts.append(f"Resume claims: {', '.join(claims)}")

        return " | ".join(parts) if parts else "No candidate profile data available."

    @staticmethod
    def _build_analysis_prompt(
        question: str,
        answer: str,
        candidate_profile: CandidateProfile | None,
        interview_context: dict[str, Any] | None,
        known_concepts: list[str] | None = None,
    ) -> str:
        """Build a structured prompt for the LLM answer analysis."""
        candidate_summary = AnswerAnalyzer._build_candidate_summary(candidate_profile)
        context_summary = json.dumps(interview_context or {}, ensure_ascii=False)
        tracked = [name.strip() for name in known_concepts or [] if name.strip()]
        tracked_concepts = (
            "\n".join(f"- {name}" for name in dict.fromkeys(tracked))
            if tracked
            else "None yet."
        )

        return f"""Analyze the candidate's answer for an interview question.

{UNTRUSTED_DATA_RULE}

Rules:
- Use only the supplied question, answer, candidate profile, and interview context.
- Do not invent or assume facts that are not present.
- Base your assessment on evidence in the answer and candidate profile.
- If the answer is vague, incomplete, or unsupported, say so explicitly.
- A candidate who says they don't know has answered honestly: record completeness as
  "incomplete", never "vague", and never describe that answer as vague.
- Keep the output strict JSON matching the AnswerAnalysis schema.

Question:
---
{question}
---

Candidate answer:
{untrusted("candidate answer", answer)}

Candidate profile summary:
{untrusted("resume", candidate_summary)}

Interview context:
{untrusted("interview so far, including the candidate's earlier answers", context_summary)}

Concepts already tracked in this interview:
{untrusted("concepts named from the candidate's earlier answers", tracked_concepts)}

Concept naming rules:
- When a concept in this answer means the same thing as a tracked concept, use the tracked
  name exactly, even if the question or the candidate words it differently (for example, a
  candidate's "request deadlines" is the tracked "request timeouts" when both mean the time
  limit placed on a request).
- Reuse a tracked name only when the meaning is the same. A related but different concept --
  a broader topic, a narrower technique, a neighbouring idea, or one that merely shares a
  word -- gets its own name.
- A concept belongs in missing_concepts only when the answer does not address it at all, in
  any wording. If the answer explains the idea in its own terms, the concept is demonstrated
  (or incorrect, if the explanation is wrong), not missing.
- Each concept appears in at most one of demonstrated_concepts, missing_concepts, and
  incorrect_concepts, and concept_evidence uses the same names.

Resume claim relationship rules:
- "contradicts" only when the answer states something that conflicts with the claim.
- A vague, evasive, or off-topic answer neither supports nor contradicts a claim: use
  "unrelated". Failing to explain a claim is not a contradiction.
- "supports" only when the answer backs the whole claim as written, and quote the part of
  the answer that does so in evidence. Supporting part of a claim does not support all of
  it: if the answer backs only part (one of several technologies, the work but not the
  stated result), use "clarifies" and quote the part of the answer that backs it in evidence.
- Claim evidence is always copied word for word from the answer: never resume text, a
  paraphrase, or "the candidate said ...". The report shows it as a quotation and checks
  that it appears in the answer.

Assess the answer for:
- technical correctness
- demonstrated concepts
- missing concepts
- incorrect concepts
- reasoning quality
- answer relevance to the question
- technical depth
- completeness
- unsupported or questionable claims
- relationship to relevant resume claims
- recommended next actions for a future interviewer
- evidence used to support the assessment
- evidence grouped per concept, listing for each demonstrated, missing, or incorrect concept only the evidence that relates to that concept

Recommended action values must be selected from this set:
probe_deeper, clarify, challenge, increase_difficulty, decrease_difficulty, change_topic, investigate_resume_claim, conclude_topic

Return valid JSON matching the AnswerAnalysis schema.
"""

    def analyze_answer(
        self,
        question: str,
        answer: str,
        candidate_profile: CandidateProfile | None = None,
        interview_context: dict[str, Any] | None = None,
        known_concepts: list[str] | None = None,
    ) -> AnswerAnalysis:
        """Analyze a candidate answer and return a structured assessment.

        known_concepts are the concept names the interview already tracks. The model is
        asked to reuse one when the meaning is the same; the result is then reconciled so
        respelled names take the tracked name and a covered concept is never also missing.
        """
        prompt = self._build_analysis_prompt(
            question=question,
            answer=answer,
            candidate_profile=candidate_profile,
            interview_context=interview_context,
            known_concepts=known_concepts,
        )

        try:
            analysis = self.llm_client.generate_structured(prompt, AnswerAnalysis)
        except UsageRefusal:
            raise
        except Exception as exc:
            raise ValueError(f"Failed to analyze answer: {exc}") from exc
        return reconcile_claim_relationships(reconcile_analysis_concepts(analysis, known_concepts or []), answer)
