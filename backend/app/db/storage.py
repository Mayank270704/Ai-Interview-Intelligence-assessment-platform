"""Supabase Storage client for original resume PDF objects.

Uses the Storage REST API directly over httpx (already a dependency) rather than the
full supabase-py SDK, to avoid pulling in its heavier transitive dependency set for
what is, here, a single upload operation against a private bucket.
"""

from __future__ import annotations

import logging

import httpx

from app.core.config import SUPABASE_RESUME_BUCKET, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL


logger = logging.getLogger(__name__)


class StorageUploadError(Exception):
    """Raised when a resume PDF cannot be stored in Supabase Storage."""


class StorageDeleteError(Exception):
    """Raised when a stored resume PDF could not be confirmed deleted."""


class StorageNotConfiguredError(StorageUploadError):
    """Raised when this deployment has no Supabase Storage credentials at all.

    Separate from a failed upload: nothing is wrong upstream, the server is
    simply missing configuration, and the caller cannot fix that by retrying.
    """


def is_configured() -> bool:
    """Whether resume PDFs can be stored at all in this environment."""
    return bool(SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY)


def resume_storage_path(candidate_id: str, resume_id: str) -> str:
    """Build the deterministic, collision-free object path for one resume's PDF.

    Keyed by candidate_id and resume_id (both server-generated UUIDs, never
    client-supplied filenames), so the path can never collide or be manipulated.
    """
    return f"{candidate_id}/{resume_id}.pdf"


def _bucket_is_missing(response: httpx.Response) -> bool:
    """Whether Storage rejected the write because the bucket itself is not there.

    Supabase reports this as HTTP 400 carrying a NoSuchBucket body, not as a 404,
    so the status alone cannot distinguish "this deployment was never set up"
    from "the upload failed". Only the documented error code is trusted -- the
    message text is not parsed.
    """
    try:
        body = response.json()
    except ValueError:
        return False
    if not isinstance(body, dict):
        return False
    return body.get("code") == "NoSuchBucket" or str(body.get("statusCode")) == "404"


def upload_resume_pdf(path: str, pdf_bytes: bytes) -> None:
    """Upload a resume PDF to the private Supabase Storage bucket.

    Raises StorageNotConfiguredError when this deployment has no usable bucket to
    write to, and StorageUploadError when a configured bucket rejects the write,
    so the caller can avoid persisting a resume record for a file that was never
    actually stored.
    """
    if not is_configured():
        raise StorageNotConfiguredError(
            "Supabase Storage is not configured: set SUPABASE_URL and "
            "SUPABASE_SERVICE_ROLE_KEY."
        )

    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_RESUME_BUCKET}/{path}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": "application/pdf",
        "x-upsert": "false",
    }

    try:
        response = httpx.post(url, headers=headers, content=pdf_bytes, timeout=30)
    except httpx.HTTPError as exc:
        raise StorageUploadError(f"Failed to reach Supabase Storage: {exc}") from exc

    if response.status_code >= 400:
        if _bucket_is_missing(response):
            # Retrying cannot help: the bucket has to be created, or
            # SUPABASE_RESUME_BUCKET has to name one that exists.
            raise StorageNotConfiguredError(
                f"Supabase Storage bucket '{SUPABASE_RESUME_BUCKET}' does not exist "
                "(set SUPABASE_RESUME_BUCKET to an existing private bucket, or "
                "create that bucket)."
            )
        raise StorageUploadError(
            f"Supabase Storage upload failed with status {response.status_code}"
        )


def delete_resume_pdf(path: str) -> bool:
    """Best-effort removal of a stored resume PDF. Returns whether it was deleted.

    Used to compensate when the database write that should have recorded an
    upload fails: the object is already in the bucket at that point, and without
    this it would be orphaned with no row referencing it.

    Deliberately never raises. It runs while another exception is propagating,
    and a failure to clean up must not replace the error that caused it -- the
    worst case is the orphan that would have been left anyway.
    """
    if not is_configured():
        return False

    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_RESUME_BUCKET}/{path}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
    }

    try:
        response = httpx.delete(url, headers=headers, timeout=15)
    except httpx.HTTPError as exc:
        logger.warning("Could not remove orphaned resume object %s: %s", path, exc)
        return False

    if response.status_code >= 400:
        logger.warning(
            "Could not remove orphaned resume object %s: storage returned %s",
            path,
            response.status_code,
        )
        return False
    return True


def _object_is_missing(response: httpx.Response) -> bool:
    """Whether Storage reports that the object (or its bucket) does not exist.

    Supabase answers a missing object with 404, or with 400 carrying a body whose
    statusCode is "404" (error "not_found"); either way there is nothing to delete.
    """
    if response.status_code == 404:
        return True
    try:
        body = response.json()
    except ValueError:
        return False
    if not isinstance(body, dict):
        return False
    return str(body.get("statusCode")) == "404" or body.get("error") in {"not_found", "Not found"}


def remove_resume_pdf(path: str) -> None:
    """Delete a stored resume PDF, for a user deleting their data.

    Unlike delete_resume_pdf this raises when the deletion cannot be confirmed,
    so the caller can keep the database rows (and so the way to retry) rather than
    lose the only record of an object still in the bucket. An object that is
    already gone counts as deleted.
    """
    if not is_configured():
        raise StorageDeleteError(
            "Supabase Storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
        )

    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_RESUME_BUCKET}/{path}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
    }
    try:
        response = httpx.delete(url, headers=headers, timeout=15)
    except httpx.HTTPError as exc:
        raise StorageDeleteError(f"Failed to reach Supabase Storage: {exc}") from exc

    if response.status_code < 400 or _object_is_missing(response):
        return
    raise StorageDeleteError(f"Supabase Storage delete failed with status {response.status_code}")
