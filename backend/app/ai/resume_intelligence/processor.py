"""Resume processor service - orchestrates the resume analysis pipeline."""

from app.ai.llm.client import LLMClient
from app.ai.llm.untrusted import UNTRUSTED_DATA_RULE, untrusted
from app.ai.resume_intelligence.claim_coverage import ensure_project_claims
from app.ai.resume_intelligence.pdf_processor import (
    extract_text_from_pdf,
    clean_resume_text,
)
from app.core.exceptions import UsageRefusal
from app.schemas.resume import CandidateProfile


class ResumeProcessor:
    """Orchestrates the resume analysis pipeline."""

    def __init__(self):
        """Initialize the resume processor with LLM client."""
        self.llm_client = LLMClient()

    def process_resume(self, pdf_bytes: bytes) -> CandidateProfile:
        """
        Process a resume PDF and extract candidate profile.

        Pipeline:
        1. Extract text from PDF
        2. Clean and normalize text
        3. Send to Gemini for structured analysis
        4. Return validated CandidateProfile

        Args:
            pdf_bytes: PDF file content as bytes

        Returns:
            CandidateProfile: Structured candidate information

        Raises:
            PDFExtractionError: If PDF extraction fails
            ValueError: If Gemini analysis fails or returns invalid data
        """
        # Step 1: Extract text from PDF
        raw_text = extract_text_from_pdf(pdf_bytes)

        # Step 2: Clean and normalize text
        cleaned_text = clean_resume_text(raw_text)

        # Step 3: Send to Gemini for structured analysis
        prompt = self._build_analysis_prompt(cleaned_text)

        try:
            candidate_profile = self.llm_client.generate_structured(
                prompt, CandidateProfile
            )
            return ensure_project_claims(candidate_profile)
        except UsageRefusal:
            raise
        except Exception as e:
            raise ValueError(f"Failed to analyze resume: {str(e)}") from e

    @staticmethod
    def _build_analysis_prompt(cleaned_text: str) -> str:
        """
        Build the prompt for Gemini to analyze the resume.

        Args:
            cleaned_text: Cleaned resume text

        Returns:
            Formatted prompt for the LLM
        """
        prompt = f"""Analyze the following resume and extract a structured candidate profile.

{UNTRUSTED_DATA_RULE}

Resume Text:
{untrusted("resume", cleaned_text)}

Instructions:
1. Extract all relevant information from the resume
2. For each field, include direct quotes or evidence from the resume
3. For claims (quantitative improvements, technical achievements, etc.), identify and categorize them
4. Do not invent information that is not in the resume
5. Return the data as structured JSON matching the CandidateProfile schema

Focus on:
- Candidate identity (name, email, phone, location)
- Professional summary if available
- Education entries with institution, degree, field
- Skills with proficiency levels
- Technologies and tools used
- Work experience with companies, positions, dates
- Projects with descriptions and technologies
- Certifications and credentials
- Achievements and awards
- Important claims that might be verified in an interview

For each major claim (e.g., "improved accuracy by 18%", "built a BERT system"), capture:
- The exact claim text
- The category (quantitative, technical, or domain)
- The context (what project or role)
- The resume evidence (exact quote)

Keep each claim to one thing an interviewer can check on its own: one skill, one
technology, or one result. When a resume line combines several, split it into
separate claims that share the same resume evidence quote. For example, "Built a
recommendation service in Python and Spark on AWS that raised click-through by 12%"
becomes four claims: "Built a recommendation service in Python", "Used Spark for the
recommendation service", "Deployed the recommendation service on AWS" and "Raised
click-through rate by 12% with the recommendation service". Never merge separate
claims into one, and do not split a single technology or result further.

Take claims from every work experience entry and every project, not only the first
or most prominent ones: each project should have at least one claim.

Return valid JSON that matches the CandidateProfile schema."""
        return prompt
