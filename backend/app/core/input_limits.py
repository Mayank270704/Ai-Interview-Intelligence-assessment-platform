"""Size limits on what clients send, with messages written for the person sending it.

Every limit is checked where the request is read (the request models in
app/schemas), so an oversized value is refused before anything is stored or sent
to the AI model. A refusal raises LimitExceeded; app.main turns it into a 422 with
{"detail": <message>, "code": "input_limit"}, which the frontend shows as written.

CandidateProfile itself carries no limits: it is also the shape the AI model's
resume analysis is parsed into, and a limit there could reject a real resume. Only
a profile a client sends is checked, by check_profile.
"""

from __future__ import annotations

import json
from typing import Any

MAX_ANSWER_CHARS = 8_000
MAX_OBJECTIVE_CHARS = 300
MAX_NAME_CHARS = 200
MAX_EMAIL_CHARS = 254

# A whole profile, as JSON. A long real resume's profile is well under half of this.
MAX_PROFILE_BYTES = 100_000
# Longest text allowed in a profile field, by field name; any other text field
# (names, dates, titles, single list entries) may have DEFAULT_PROFILE_FIELD_CHARS.
PROFILE_FIELD_CHARS = {
    "professional_summary": 3_000,
    "description": 2_000,
    "resume_evidence": 1_000,
    "claim_text": 500,
    "context": 300,
    "url": 500,
}
DEFAULT_PROFILE_FIELD_CHARS = 200
# Most entries allowed in a profile list, by field name.
PROFILE_LIST_ITEMS = {
    "education": 15,
    "skills": 150,
    "technologies": 150,
    "experience": 40,
    "projects": 40,
    "certifications": 50,
    "achievements": 50,
    "claims": 150,
    "languages": 30,
}
DEFAULT_PROFILE_LIST_ITEMS = 50

# Total request body size. File uploads get their own file limit plus room for
# the form fields around it; anything else is JSON well under this.
MAX_JSON_REQUEST_BYTES = 256 * 1024
FORM_OVERHEAD_BYTES = 1024 * 1024


class LimitExceeded(ValueError):
    """A value is larger than its limit; the message says which and by how much."""


def _count(value: int) -> str:
    return f"{value:,}"


def check_text(value: str | None, limit: int, label: str) -> str | None:
    """Return value unchanged, or raise LimitExceeded if it has more than limit characters."""
    if value is not None and len(value) > limit:
        raise LimitExceeded(
            f"{label} can be at most {_count(limit)} characters; this one has {_count(len(value))}."
        )
    return value


def _profile_problem(value: Any, path: str, key: str | None) -> str | None:
    if isinstance(value, str):
        limit = PROFILE_FIELD_CHARS.get(key or "", DEFAULT_PROFILE_FIELD_CHARS)
        if len(value) > limit:
            return (
                f"The resume profile's {path} has {_count(len(value))} characters; "
                f"the maximum is {_count(limit)}."
            )
    elif isinstance(value, dict):
        for child_key, child in value.items():
            problem = _profile_problem(child, f"{path}.{child_key}" if path else child_key, child_key)
            if problem:
                return problem
    elif isinstance(value, list):
        limit = PROFILE_LIST_ITEMS.get(key or "", DEFAULT_PROFILE_LIST_ITEMS)
        if len(value) > limit:
            return f"The resume profile's {path} list has {_count(len(value))} entries; the maximum is {_count(limit)}."
        for index, child in enumerate(value):
            # An entry of a list of plain text (languages, a project's technologies)
            # is a short name, so it takes the default text limit.
            problem = _profile_problem(child, f"{path}[{index}]", None if isinstance(child, str) else key)
            if problem:
                return problem
    return None


def check_profile(profile: Any) -> Any:
    """Return a client-sent CandidateProfile unchanged, or raise LimitExceeded.

    Checks its total size, every list's length and every text field's length.
    """
    if profile is None:
        return None
    data = profile.model_dump(mode="json")
    size = len(json.dumps(data, ensure_ascii=False).encode("utf-8"))
    if size > MAX_PROFILE_BYTES:
        raise LimitExceeded(
            f"The resume profile is {_count(size // 1000)} KB; the maximum is {_count(MAX_PROFILE_BYTES // 1000)} KB."
        )
    problem = _profile_problem(data, "", None)
    if problem:
        raise LimitExceeded(problem)
    return profile
