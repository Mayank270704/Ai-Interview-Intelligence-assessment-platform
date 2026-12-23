import type { ResumeUploadResponse } from "@/services/api/types";

/**
 * The most recently extracted profiles, held in memory for this page load only.
 *
 * The API has no endpoint to read a profile back, and resume content must not
 * be written to browser storage. Holding it in a module variable lets the
 * analysis page link back to the profile during the same visit: client-side
 * navigation keeps it, while a reload or a logout (which reloads the page)
 * discards it. Each entry records the user it belongs to, so a different
 * account signing in on the same tab never sees it.
 */

interface Remembered {
  ownerId: string;
  fileName: string;
  fileSize: number;
  result: ResumeUploadResponse;
}

const MAX_ENTRIES = 5;
const memory = new Map<string, Remembered>();

export function rememberProfile(ownerId: string, file: { name: string; size: number }, result: ResumeUploadResponse): void {
  memory.delete(result.resume_id);
  memory.set(result.resume_id, { ownerId, fileName: file.name, fileSize: file.size, result });
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    memory.delete(oldest);
  }
}

export function recallProfile(ownerId: string | null | undefined, resumeId: string | null | undefined): Remembered | null {
  if (!ownerId || !resumeId) {
    return null;
  }
  const entry = memory.get(resumeId);
  return entry && entry.ownerId === ownerId ? entry : null;
}

/** Drop a deleted resume's profile, so it is never shown again in this visit. */
export function forgetProfile(resumeId: string): void {
  memory.delete(resumeId);
}

/** For tests. */
export function forgetAllProfiles(): void {
  memory.clear();
}
