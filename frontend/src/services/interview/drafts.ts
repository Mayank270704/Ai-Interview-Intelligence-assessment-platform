/**
 * Typed answers kept in sessionStorage until the server accepts them, so a
 * reload, a crash or an accidental navigation doesn't lose a long answer.
 *
 * Keyed per interview and per turn, so a draft never appears under a different
 * question. sessionStorage is per tab and is cleared when the tab closes. Only
 * the candidate's own answer text is stored; never resume content.
 */

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

const PREFIX = "interview-answer-draft:";

export function draftKey(interviewId: string, turnId: string): string {
  return `${PREFIX}${interviewId}:${turnId}`;
}

/** sessionStorage, or null where it's unavailable (private modes, storage disabled). */
export function browserDraftStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadDraft(storage: DraftStorage | null, interviewId: string, turnId: string): string {
  try {
    return storage?.getItem(draftKey(interviewId, turnId)) ?? "";
  } catch {
    return "";
  }
}

/** Saves the draft; a blank draft is removed instead. Never throws (quota, disabled storage). */
export function saveDraft(storage: DraftStorage | null, interviewId: string, turnId: string, text: string): void {
  if (!storage) {
    return;
  }
  try {
    if (text.trim()) {
      storage.setItem(draftKey(interviewId, turnId), text);
    } else {
      storage.removeItem(draftKey(interviewId, turnId));
    }
  } catch {
    // A full or disabled storage only means the draft isn't kept.
  }
}

/** Removes every draft of this interview: called once an answer is accepted. */
export function clearInterviewDrafts(storage: DraftStorage | null, interviewId: string): void {
  if (!storage) {
    return;
  }
  try {
    const prefix = `${PREFIX}${interviewId}:`;
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(prefix)) {
        keys.push(key);
      }
    }
    keys.forEach((key) => storage.removeItem(key));
  } catch {
    // Nothing to do: a draft left behind is keyed to a turn that is already answered.
  }
}
