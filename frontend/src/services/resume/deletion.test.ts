import assert from "node:assert/strict";
import { test } from "node:test";

import type { ResumeListItem } from "@/services/api/types";

import { deleteButtonLabel, deletionDone, deletionWarning, resumeLabel } from "./deletion.ts";

function item(overrides: Partial<ResumeListItem> = {}): ResumeListItem {
  return {
    resume_id: "r1",
    candidate_id: "c1",
    full_name: "Jane Doe",
    headline: "Data Scientist at Acme",
    uploaded_at: "2026-12-23T10:00:00Z",
    interview_count: 2,
    has_stored_pdf: true,
    ...overrides,
  };
}

test("the warning states how many interviews will be deleted", () => {
  assert.equal(
    deletionWarning(item()),
    "This permanently deletes the resume and the profile read from it, the stored PDF and 2 interviews with their answers and reports. It can't be undone.",
  );
  assert.match(deletionWarning(item({ interview_count: 1 })), /1 interview with their answers/);
  assert.match(deletionWarning(item({ interview_count: 0, has_stored_pdf: false })), /and no interviews \(none used this resume\)\./);
});

test("the button names the interviews too", () => {
  assert.equal(deleteButtonLabel(item()), "Delete resume and 2 interviews");
  assert.equal(deleteButtonLabel(item({ interview_count: 0 })), "Delete resume");
});

test("labels fall back to the upload date", () => {
  assert.equal(resumeLabel(item(), "23 Dec 2026"), "Jane Doe · Data Scientist at Acme");
  assert.equal(resumeLabel(item({ full_name: null, headline: " " }), "23 Dec 2026"), "Resume uploaded 23 Dec 2026");
});

test("the result says what was deleted", () => {
  assert.equal(
    deletionDone({ resume_id: "r1", pdf_deleted: true, interviews_deleted: 3, candidate_deleted: true }),
    "Your resume, its stored PDF and 3 interviews were deleted.",
  );
  assert.equal(
    deletionDone({ resume_id: "r1", pdf_deleted: false, interviews_deleted: 0, candidate_deleted: false }),
    "Your resume was deleted.",
  );
});
