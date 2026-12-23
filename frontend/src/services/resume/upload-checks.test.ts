import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_RESUME_BYTES,
  checkResumeFile,
  formatFileSize,
  hasPdfSignature,
  resumeUploadErrorMessage,
} from "./upload-checks.ts";

const pdf = (size: number, name = "resume.pdf", type = "application/pdf") => ({ name, size, type });
const apiError = (status: number, message = "client message") => Object.assign(new Error(message), { status });

test("the limit matches the server: 10 * 1024 * 1024 bytes", () => {
  assert.equal(MAX_RESUME_BYTES, 10_485_760);
  assert.equal(checkResumeFile(pdf(MAX_RESUME_BYTES)), null);
  assert.match(checkResumeFile(pdf(MAX_RESUME_BYTES + 1)) ?? "", /limit is 10 MB/);
});

test("an oversized file says how big it is", () => {
  assert.match(checkResumeFile(pdf(14.2 * 1024 * 1024)) ?? "", /is 14\.2 MB/);
});

test("a file barely over the limit never reads as '10.0 MB, limit 10 MB'", () => {
  const message = checkResumeFile(pdf(MAX_RESUME_BYTES + 1)) ?? "";
  assert.match(message, /is just over 10 MB\. The limit is 10 MB/);
  assert.doesNotMatch(message, /10\.0 MB/);
});

test("empty files are caught before upload", () => {
  assert.match(checkResumeFile(pdf(0)) ?? "", /is empty/);
});

test("non-PDF files are named and explained", () => {
  assert.match(checkResumeFile(pdf(2000, "resume.docx", "application/vnd.openxmlformats")) ?? "", /"resume\.docx" isn't a PDF/);
  assert.match(checkResumeFile(pdf(2000, "photo.png", "image/png")) ?? "", /isn't a PDF/);
});

test("a .pdf name or the PDF MIME type is enough to pass the name check", () => {
  assert.equal(checkResumeFile(pdf(2000, "RESUME.PDF", "")), null);
  assert.equal(checkResumeFile(pdf(2000, "resume", "application/pdf")), null);
});

test("the PDF signature check looks at content, not the name", () => {
  assert.equal(hasPdfSignature(new TextEncoder().encode("%PDF-1.7\n")), true);
  assert.equal(hasPdfSignature(new TextEncoder().encode("PK\u0003\u0004")), false);
  assert.equal(hasPdfSignature(new Uint8Array([0x25, 0x50])), false);
});

test("file sizes read naturally", () => {
  assert.equal(formatFileSize(512), "1 KB");
  assert.equal(formatFileSize(820 * 1024), "820 KB");
  assert.equal(formatFileSize(2.45 * 1024 * 1024), "2.5 MB");
});

test("server failures get upload-specific wording", () => {
  assert.match(resumeUploadErrorMessage(apiError(413), "cv.pdf"), /larger than 10 MB/);
  assert.match(resumeUploadErrorMessage(apiError(415), "cv.pdf"), /isn't a valid PDF/);
  assert.match(resumeUploadErrorMessage(apiError(422, "We couldn't process that file or request."), "cv.pdf"), /couldn't read any text in "cv\.pdf"/);
  const unavailable = resumeUploadErrorMessage(apiError(502, "The AI service didn't respond in time."), "cv.pdf");
  assert.match(unavailable, /couldn't be analysed/);
});

test("a PDF with too many pages shows the server's reason, not the file-size message", () => {
  const tooLong = Object.assign(new Error("Resume PDFs can be at most 15 pages; this one has 16."), {
    status: 413,
    code: "resume_too_long",
  });
  assert.equal(resumeUploadErrorMessage(tooLong, "cv.pdf"), '"cv.pdf": Resume PDFs can be at most 15 pages; this one has 16.');
  // A body over the byte limit is still described as too large.
  const tooBig = Object.assign(new Error("This request is too large: the limit is 11 MB."), { status: 413, code: "input_limit" });
  assert.match(resumeUploadErrorMessage(tooBig, "cv.pdf"), /larger than 10 MB/);
});

test("network and configuration messages from the client pass through", () => {
  assert.equal(resumeUploadErrorMessage(apiError(0, "Unable to reach the server."), "cv.pdf"), "Unable to reach the server.");
  assert.equal(
    resumeUploadErrorMessage(apiError(503, "Resume storage is not configured on this server"), "cv.pdf"),
    "Resume storage is not configured on this server"
  );
});
