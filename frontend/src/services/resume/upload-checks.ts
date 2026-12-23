/**
 * Checks a resume file in the browser before it is sent, and words upload
 * failures for people.
 *
 * The rules mirror the backend exactly (backend app/api/v1/resumes.py):
 *   - at most 10 MB, where MB is 1024 * 1024 bytes;
 *   - not empty;
 *   - the bytes start with "%PDF-" (the server checks content, not the name).
 * Checking first means an obvious mistake is explained instantly instead of
 * after an upload, and a 422 from the server can then only mean "unreadable".
 */

export const MAX_RESUME_BYTES = 10 * 1024 * 1024;
export const MAX_RESUME_LABEL = "10 MB";
/** The server refuses longer PDFs (backend pdf_processor.MAX_RESUME_PAGES). */
export const MAX_RESUME_PAGES = 15;
/** The server's code for a PDF with too many pages or too much text. */
export const RESUME_TOO_LONG_CODE = "resume_too_long";

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

export interface FileLike {
  name: string;
  size: number;
  type: string;
}

/** "2.4 MB", "820 KB": one decimal for MB, whole KB below 1 MB. */
export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function looksLikePdfByName(file: FileLike): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

/** Checks that need only the file's metadata. Returns a message, or null. */
export function checkResumeFile(file: FileLike): string | null {
  if (!looksLikePdfByName(file)) {
    return `"${file.name}" isn't a PDF. Save or export your resume as a PDF, then upload that file.`;
  }
  if (file.size === 0) {
    return `"${file.name}" is empty. Export the PDF again, then upload the new file.`;
  }
  if (file.size > MAX_RESUME_BYTES) {
    // A file a few bytes over still rounds to "10.0 MB", which would read as
    // "10.0 MB, limit 10 MB" -- say what is actually true instead.
    const shown = formatFileSize(file.size);
    const size = shown === `${MAX_RESUME_BYTES / (1024 * 1024)}.0 MB` ? `just over ${MAX_RESUME_LABEL}` : shown;
    return `"${file.name}" is ${size}. The limit is ${MAX_RESUME_LABEL}. Export it again with images removed or compressed.`;
  }
  return null;
}

/** True when the first bytes are the PDF signature the server requires. */
export function hasPdfSignature(firstBytes: Uint8Array): boolean {
  return PDF_SIGNATURE.every((byte, index) => firstBytes[index] === byte);
}

export function notAPdfMessage(name: string): string {
  return `"${name}" is named like a PDF but isn't a valid PDF file. Export your resume as a PDF again, then upload the new file.`;
}

function statusOf(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    return error.status;
  }
  return null;
}

function codeOf(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

/**
 * The shared API client drops the server's detail for 422 and says "AI
 * service" for every 502; for an upload, both need resume-specific words.
 */
export function resumeUploadErrorMessage(error: unknown, fileName: string): string {
  switch (statusOf(error)) {
    case 413:
      // Too many pages or too much text: the server's message says which.
      if (codeOf(error) === RESUME_TOO_LONG_CODE && error instanceof Error && error.message) {
        return `"${fileName}": ${error.message}`;
      }
      return `"${fileName}" is larger than ${MAX_RESUME_LABEL}. Export it again with images removed or compressed.`;
    case 415:
      return notAPdfMessage(fileName);
    case 422:
      return `We couldn't read any text in "${fileName}". It may be a scanned image, password-protected or damaged. Export a text-based PDF from your editor and upload that.`;
    case 502:
      return "Your resume couldn't be analysed right now. Try uploading it again in a moment.";
    default:
      // 0 (network), 401 (handled by the session), 503 (storage not configured)
      // already carry accurate messages from the client.
      return error instanceof Error && error.message ? error.message : "The upload didn't complete. Try again.";
  }
}
