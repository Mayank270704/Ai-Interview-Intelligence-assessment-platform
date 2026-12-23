"""PDF extraction and text cleaning for resumes."""

import logging
import re
from io import BytesIO

from pypdf import PdfReader

logger = logging.getLogger(__name__)

# A resume longer than this is not a resume; checked before any text is extracted.
MAX_RESUME_PAGES = 15
# Fifteen dense pages come to about 60,000 characters. Extraction stops as soon as
# a file passes this, so a PDF stuffed with hidden text costs little to refuse.
MAX_RESUME_TEXT_CHARS = 60_000


class PDFExtractionError(Exception):
    """Error during PDF extraction."""

    pass


class PDFTooLarge(PDFExtractionError):
    """The PDF has more pages or text than a resume would; the message says which."""


def extract_text_from_pdf(pdf_bytes: bytes) -> str:
    """
    Extract text from PDF bytes.

    Args:
        pdf_bytes: PDF file content as bytes

    Returns:
        Extracted text from PDF

    Raises:
        PDFExtractionError: If PDF is invalid or unreadable
    """
    if not pdf_bytes:
        raise PDFExtractionError("PDF is empty")

    try:
        pdf_file = BytesIO(pdf_bytes)
        reader = PdfReader(pdf_file)

        page_count = len(reader.pages)
        if page_count == 0:
            raise PDFExtractionError("PDF has no pages")
        if page_count > MAX_RESUME_PAGES:
            raise PDFTooLarge(
                f"Resume PDFs can be at most {MAX_RESUME_PAGES} pages; this one has {page_count}."
            )

        text = ""
        for page in reader.pages:
            extracted = page.extract_text()
            if extracted:
                text += extracted + "\n"
            if len(text) > MAX_RESUME_TEXT_CHARS:
                raise PDFTooLarge(
                    f"This PDF has more text than a resume would (over {MAX_RESUME_TEXT_CHARS:,} "
                    "characters). Please upload a shorter resume."
                )

        if not text or not text.strip():
            raise PDFExtractionError("PDF contains no extractable text")

        return text

    except Exception as e:
        if isinstance(e, PDFExtractionError):
            raise
        # pypdf's own message describes the file's internals; it goes to the log.
        logger.warning("Could not read an uploaded PDF: %s", e)
        raise PDFExtractionError("This PDF couldn't be read. Please upload a standard PDF resume.") from e


def clean_resume_text(text: str) -> str:
    """
    Clean and normalize resume text.

    Args:
        text: Raw extracted text from PDF

    Returns:
        Cleaned text
    """
    # Remove multiple spaces
    text = re.sub(r" {2,}", " ", text)

    # Remove multiple newlines, but preserve structure
    text = re.sub(r"\n{3,}", "\n\n", text)

    # Remove leading/trailing whitespace from lines
    lines = [line.strip() for line in text.split("\n")]

    # Remove empty lines but preserve some structure
    lines = [line for line in lines if line]

    # Rejoin with single newline
    text = "\n".join(lines)

    # Remove control characters (except newlines)
    text = re.sub(r"[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]", "", text)

    return text.strip()
