"""Make sure every project on a resume has claims, and that they're spread out.

The model sometimes extracts claims from only some projects. Every project the
resume lists is something an interviewer can ask about, so a project left without
a claim gets one, built only from what the resume says about it. Claims are then
interleaved by project or role, so the places that look at the first few claims
(the question and decision prompts) see every project rather than the first one's
claims only.
"""

from __future__ import annotations

from app.schemas.resume import CandidateProfile, Claim, Project


def _fold(text: str | None) -> str:
    return " ".join((text or "").casefold().split())


def _mentions_project(claim: Claim, project: Project) -> bool:
    name = _fold(project.name)
    if name and any(name in _fold(part) for part in (claim.context, claim.claim_text, claim.resume_evidence)):
        return True
    evidence = _fold(claim.resume_evidence)
    return bool(evidence) and any(
        evidence in _fold(source) for source in (project.resume_evidence, project.description)
    )


def _project_claim(project: Project) -> Claim:
    """One claim from the project's own entry; nothing is added that the resume didn't say."""
    action = f"Worked as {project.role} on" if project.role else "Built"
    return Claim(
        claim_text=f"{action} the {project.name} project",
        category="technical",
        context=f"Project: {project.name}",
        resume_evidence=project.resume_evidence or project.description or project.name,
    )


def _interleave(claims: list[Claim]) -> list[Claim]:
    """Round-robin across contexts, keeping each context's own order."""
    groups: dict[str, list[Claim]] = {}
    for claim in claims:
        groups.setdefault(_fold(claim.context), []).append(claim)
    ordered: list[Claim] = []
    queues = list(groups.values())
    while any(queues):
        for queue in queues:
            if queue:
                ordered.append(queue.pop(0))
    return ordered


def ensure_project_claims(profile: CandidateProfile) -> CandidateProfile:
    claims = list(profile.claims)
    for project in profile.projects:
        if project.name.strip() and not any(_mentions_project(claim, project) for claim in claims):
            claims.append(_project_claim(project))
    return profile.model_copy(update={"claims": _interleave(claims)})
