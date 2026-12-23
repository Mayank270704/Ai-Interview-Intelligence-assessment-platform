/*
 * Wording for deleting a resume and everything built on it: what will go, and
 * what went. Pure, so it is tested without a browser.
 */
import type { ResumeDeletionResponse, ResumeListItem } from "@/services/api/types";

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "Jane Doe · Data Scientist at Acme", or a dated fallback when the resume named neither. */
export function resumeLabel(item: ResumeListItem, uploaded: string | null): string {
  const parts = [item.full_name, item.headline].filter((part): part is string => Boolean(part && part.trim()));
  if (parts.length) {
    return parts.join(" · ");
  }
  return uploaded ? `Resume uploaded ${uploaded}` : "Your resume";
}

/** What the confirmation says will be deleted, including how many interviews. */
export function deletionWarning(item: ResumeListItem): string {
  const pieces = ["the resume and the profile read from it"];
  if (item.has_stored_pdf) {
    pieces.push("the stored PDF");
  }
  if (item.interview_count > 0) {
    pieces.push(`${plural(item.interview_count, "interview")} with their answers and reports`);
  } else {
    pieces.push("no interviews (none used this resume)");
  }
  const list = pieces.length > 1 ? `${pieces.slice(0, -1).join(", ")} and ${pieces[pieces.length - 1]}` : pieces[0];
  return `This permanently deletes ${list}. It can't be undone.`;
}

export function deleteButtonLabel(item: ResumeListItem): string {
  return item.interview_count > 0
    ? `Delete resume and ${plural(item.interview_count, "interview")}`
    : "Delete resume";
}

/** The confirmation shown after a successful deletion. */
export function deletionDone(result: ResumeDeletionResponse): string {
  const parts = ["Your resume"];
  if (result.pdf_deleted) {
    parts.push("its stored PDF");
  }
  if (result.interviews_deleted > 0) {
    parts.push(plural(result.interviews_deleted, "interview"));
  }
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `${list} ${parts.length > 1 ? "were" : "was"} deleted.`;
}
