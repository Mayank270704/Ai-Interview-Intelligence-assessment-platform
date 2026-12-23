import assert from "node:assert/strict";
import { test } from "node:test";

import type { UsageStatus } from "@/services/api/types";

import { usageNote } from "./note.ts";

const NOW = new Date("2026-12-23T15:00:00Z");
const LOCAL = { locale: "en-US", timeZone: "Asia/Kolkata" };

function status(overrides: Partial<UsageStatus> = {}): UsageStatus {
  return {
    ai_enabled: true,
    limits_enabled: true,
    new_work_open: true,
    interviews_used: 1,
    interviews_limit: 3,
    uploads_used: 0,
    uploads_limit: 5,
    max_answers_per_interview: 10,
    user_reset_at: "2026-12-24T00:00:00Z",
    ai_reset_at: "2026-12-24T08:00:00Z",
    ...overrides,
  };
}

test("shows what is left today", () => {
  assert.deepEqual(usageNote(status(), "interviews", NOW, LOCAL), { tone: "info", text: "2 of 3 interviews left today." });
  assert.deepEqual(usageNote(status(), "uploads", NOW, LOCAL), { tone: "info", text: "5 of 5 resume uploads left today." });
});

test("a used-up limit says when it resets, in local time", () => {
  const note = usageNote(status({ interviews_used: 3 }), "interviews", NOW, LOCAL);
  assert.equal(note?.tone, "blocked");
  assert.match(note?.text ?? "", /^You've used today's 3 interviews\. You can start another tomorrow at 5:30\sAM GMT\+5:30\.$/);
});

test("closed new work uses the AI reset time, not the per-user one", () => {
  const note = usageNote(status({ new_work_open: false }), "uploads", NOW, LOCAL);
  assert.equal(note?.tone, "blocked");
  assert.match(note?.text ?? "", /They reopen tomorrow at 1:30\sPM GMT\+5:30\.$/);
});

test("paused AI and switched-off limits", () => {
  assert.equal(usageNote(status({ ai_enabled: false }), "interviews", NOW, LOCAL)?.tone, "blocked");
  assert.equal(usageNote(status({ limits_enabled: false }), "interviews", NOW, LOCAL), null);
});
