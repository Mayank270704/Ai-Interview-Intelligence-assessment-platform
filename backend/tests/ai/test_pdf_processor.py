"""Tests for PDF extraction and text cleaning."""

import pytest

from pdf_support import text_pdf

from app.ai.resume_intelligence import pdf_processor
from app.ai.resume_intelligence.pdf_processor import (
    MAX_RESUME_PAGES,
    MAX_RESUME_TEXT_CHARS,
    PDFTooLarge,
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


def test_a_real_multi_page_resume_is_read_in_page_order():
    pdf = text_pdf([["Sam Example", "Python developer"], ["Projects", "Built a FAISS search app"]])
    text = clean_resume_text(extract_text_from_pdf(pdf))
    assert text.index("Sam Example") < text.index("Python developer") < text.index("Built a FAISS search app")


def test_a_15_page_resume_is_read():
    assert MAX_RESUME_PAGES == 15
    pdf = text_pdf([[f"Page {n} heading"] for n in range(1, 16)])
    text = extract_text_from_pdf(pdf)
    assert "Page 1 heading" in text and "Page 15 heading" in text


def test_a_16_page_pdf_is_refused_before_any_text_is_extracted(monkeypatch):
    pdf = text_pdf([[f"Page {n}"] for n in range(1, 17)])
    extracted = []
    monkeypatch.setattr(pdf_processor.PdfReader, "pages", property(lambda self: _Pages(16, extracted)))
    with pytest.raises(PDFTooLarge, match=r"^Resume PDFs can be at most 15 pages; this one has 16\.$"):
        extract_text_from_pdf(pdf)
    assert extracted == []


class _Pages(list):
    """Stands in for reader.pages: knows its length, records any page read."""

    def __init__(self, count, read):
        super().__init__(range(count))
        self.read = read

    def __iter__(self):
        for index in range(len(self)):
            self.read.append(index)
            yield None


def test_a_real_16_page_pdf_is_refused():
    with pytest.raises(PDFTooLarge, match="at most 15 pages; this one has 16"):
        extract_text_from_pdf(text_pdf([["x"]] * 16))


def test_text_extraction_stops_once_past_the_cap(monkeypatch):
    assert MAX_RESUME_TEXT_CHARS == 60_000
    from pypdf import PageObject

    real_extract = PageObject.extract_text
    calls = []

    def counting_extract(self, *args, **kwargs):
        calls.append(1)
        return real_extract(self, *args, **kwargs)

    monkeypatch.setattr(PageObject, "extract_text", counting_extract)
    # Each page holds about 7,000 characters, so the cap is passed on page 9 and
    # the remaining six pages are never read.
    pages = [["A" * 100] * 70 for _ in range(15)]
    with pytest.raises(PDFTooLarge, match=r"more text than a resume would \(over 60,000 characters\)"):
        extract_text_from_pdf(text_pdf(pages))
    assert len(calls) == 9


def test_a_long_but_normal_resume_is_under_the_text_cap():
    pages = [["Experience line " + str(n) * 40] * 40 for n in range(3)]
    assert len(extract_text_from_pdf(text_pdf(pages))) < MAX_RESUME_TEXT_CHARS


def test_an_unreadable_pdf_does_not_reveal_pypdf_internals(caplog):
    with pytest.raises(PDFExtractionError) as raised:
        extract_text_from_pdf(b"%PDF-1.4\nnot really a pdf")
    assert str(raised.value) == "This PDF couldn't be read. Please upload a standard PDF resume."
    assert not isinstance(raised.value, PDFTooLarge)
    assert "Could not read an uploaded PDF" in caplog.text


def test_pypdf_is_7_2_or_newer_and_required_so():
    from importlib.metadata import version
    from pathlib import Path

    installed = tuple(int(part) for part in version("pypdf").split(".")[:2])
    assert installed >= (7, 2)
    requirements = (Path(__file__).resolve().parents[2] / "requirements.txt").read_text(encoding="utf-8")
    assert "pypdf>=7.2.0,<8.0.0" in requirements.splitlines()
