"""Tests for PDF extraction and text cleaning."""

import pytest

from app.ai.resume_intelligence.pdf_processor import (
    extract_text_from_pdf,
    clean_resume_text,
    PDFExtractionError,
)


def test_extract_text_from_empty_bytes():
    """Test that empty PDF bytes raise an error."""
    with pytest.raises(PDFExtractionError, match="PDF is empty"):
        extract_text_from_pdf(b"")


def test_extract_text_from_invalid_pdf():
    """Test that invalid PDF bytes raise an error."""
    invalid_pdf = b"This is not a valid PDF"
    with pytest.raises(PDFExtractionError):
        extract_text_from_pdf(invalid_pdf)


def test_clean_resume_text_removes_extra_spaces():
    """Test that clean_resume_text removes extra spaces."""
    text = "John    Doe    Senior    Engineer"
    cleaned = clean_resume_text(text)
    assert cleaned == "John Doe Senior Engineer"


def test_clean_resume_text_normalizes_newlines():
    """Test that multiple newlines are normalized."""
    text = "Line 1\n\n\n\nLine 2\n\n\n\nLine 3"
    cleaned = clean_resume_text(text)
    assert cleaned == "Line 1\nLine 2\nLine 3"


def test_clean_resume_text_removes_empty_lines():
    """Test that empty lines are removed."""
    text = "Line 1\n\nLine 2\n\nLine 3"
    cleaned = clean_resume_text(text)
    assert "Line 1" in cleaned
    assert "Line 2" in cleaned
    assert "Line 3" in cleaned


def test_clean_resume_text_strips_whitespace():
    """Test that leading/trailing whitespace is removed from lines."""
    text = "  Line 1  \n  Line 2  \n  Line 3  "
    cleaned = clean_resume_text(text)
    assert cleaned == "Line 1\nLine 2\nLine 3"


def test_clean_resume_text_preserves_content():
    """Test that important content is preserved."""
    text = "Skills: Python, Java, SQL\nExperience: 5 years"
    cleaned = clean_resume_text(text)
    assert "Python" in cleaned
    assert "Java" in cleaned
    assert "SQL" in cleaned
    assert "5 years" in cleaned


# --- Real PDFs ---------------------------------------------------------------------


def text_pdf(pages: list[list[str]]) -> bytes:
    """A minimal but real PDF with one page per entry, each line drawn as Helvetica text."""
    count = len(pages)
    objects = ["<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{3 + 2 * i} 0 R" for i in range(count))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {count} >>")
    font = 3 + 2 * count
    for i, lines in enumerate(pages):
        escaped = [line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") for line in lines]
        stream = "BT /F1 11 Tf 50 780 Td 14 TL " + " ".join(f"({line}) Tj T*" for line in escaped) + " ET"
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {4 + 2 * i} 0 R "
            f"/Resources << /Font << /F1 {font} 0 R >> >> >>"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    objects.append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out, offsets = "%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n" + "".join(f"{o:010d} 00000 n \n" for o in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    return out.encode("latin-1")


def test_a_real_multi_page_resume_is_read_in_page_order():
    pdf = text_pdf([["Sam Example", "Python developer"], ["Projects", "Built a FAISS search app"]])
    text = clean_resume_text(extract_text_from_pdf(pdf))
    assert text.index("Sam Example") < text.index("Python developer") < text.index("Built a FAISS search app")


def test_pypdf_is_7_2_or_newer_and_required_so():
    from importlib.metadata import version
    from pathlib import Path

    installed = tuple(int(part) for part in version("pypdf").split(".")[:2])
    assert installed >= (7, 2)
    requirements = (Path(__file__).resolve().parents[2] / "requirements.txt").read_text(encoding="utf-8")
    assert "pypdf>=7.2.0,<8.0.0" in requirements.splitlines()
