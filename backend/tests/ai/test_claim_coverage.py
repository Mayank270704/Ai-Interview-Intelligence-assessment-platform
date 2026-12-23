"""Every project on a resume ends up with a claim, and claims alternate across projects."""

from app.ai.resume_intelligence.claim_coverage import ensure_project_claims
from app.ai.resume_intelligence.processor import ResumeProcessor
from app.schemas.resume import CandidateIdentity, CandidateProfile, Claim, Project


def _claim(text: str, context: str, evidence: str = "quote") -> Claim:
    return Claim(claim_text=text, category="technical", context=context, resume_evidence=evidence)


def _profile(claims, projects) -> CandidateProfile:
    return CandidateProfile(identity=CandidateIdentity(full_name="Sam Sample"), claims=claims, projects=projects)


def test_a_project_without_claims_gets_one_from_its_own_entry():
    profile = _profile(
        [_claim("Built a chat bot in Python", "Project: ChatBot")],
        [
            Project(name="ChatBot", description="A support chat bot."),
            Project(name="Fraud Detector", role="Lead developer", resume_evidence="Fraud Detector: flagged 2% of orders."),
            Project(name="Weather App", description="A weather dashboard in React."),
        ],
    )
    claims = ensure_project_claims(profile).claims
    texts = [claim.claim_text for claim in claims]
    assert "Worked as Lead developer on the Fraud Detector project" in texts
    assert "Built the Weather App project" in texts
    added = {claim.claim_text: claim for claim in claims}
    assert added["Worked as Lead developer on the Fraud Detector project"].resume_evidence == (
        "Fraud Detector: flagged 2% of orders."
    )
    assert added["Built the Weather App project"].resume_evidence == "A weather dashboard in React."
    assert len(claims) == 3  # ChatBot already had one


def test_a_claim_matching_by_evidence_counts_as_covering_the_project():
    profile = _profile(
        [_claim("Cut costs by 20%", "Backend role", evidence="cut costs by 20%")],
        [Project(name="Billing rewrite", description="Rewrote billing and cut costs by 20% in a quarter.")],
    )
    assert len(ensure_project_claims(profile).claims) == 1


def test_claims_alternate_across_projects_so_early_caps_see_all_of_them():
    claims = [_claim(f"A{i}", "Project: A") for i in range(4)] + [_claim("B0", "Project: B"), _claim("C0", "Project: C")]
    ordered = [claim.claim_text for claim in ensure_project_claims(_profile(claims, [])).claims]
    assert ordered == ["A0", "B0", "C0", "A1", "A2", "A3"]


def test_nothing_changes_for_a_resume_without_projects_or_claims():
    assert ensure_project_claims(_profile([], [])).claims == []


def test_the_prompt_asks_for_claims_from_every_project():
    prompt = ResumeProcessor._build_analysis_prompt("resume text")
    assert "every work experience entry and every project" in prompt
