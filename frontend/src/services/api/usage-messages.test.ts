import assert from "node:assert/strict";
import { test } from "node:test";

import { formatResetTime, usageRefusalMessage } from "./usage-messages.ts";

/*
 * Reset times arrive as UTC instants and must read in the visitor's own zone.
 * The zone is passed explicitly so the tests do not depend on the machine's.
 */

const RESET = new Date("2026-12-24T00:00:00Z"); // midnight UTC
const NOW = new Date("2026-12-23T15:00:00Z");

test("a UTC reset is shown in the visitor's local time, not UTC", () => {
  // Midnight UTC is 5:30 in the morning in India, the next calendar day.
  const india = formatResetTime(RESET, NOW, { locale: "en-US", timeZone: "Asia/Kolkata" });
  assert.match(india, /^tomorrow at 5:30\sAM GMT\+5:30$/);

  // ...and still the same evening in California.
  const california = formatResetTime(RESET, NOW, { locale: "en-US", timeZone: "America/Los_Angeles" });
  assert.match(california, /^today at 4:00\sPM PST$/);
});

test("a reset more than a day away names the day", () => {
  const text = formatResetTime(new Date("2026-12-26T08:00:00Z"), NOW, { locale: "en-US", timeZone: "UTC" });
  assert.match(text, /^on Sat, Dec 26 at 8:00\sAM UTC$/);
});

test("a daily-limit refusal adds when to try again", () => {
  const message = usageRefusalMessage(
    { detail: "You've started 3 interviews today, the daily limit.", code: "daily_interviews_limit", reset_at: "2026-12-24T00:00:00Z" },
    NOW,
    { locale: "en-US", timeZone: "Asia/Kolkata" },
  );
  assert.match(message ?? "", /^You've started 3 interviews today, the daily limit\. You can try again tomorrow at 5:30\sAM GMT\+5:30\.$/);
});

test("closed new work says when uploads and interviews reopen", () => {
  const message = usageRefusalMessage(
    { detail: "New uploads and interviews are paused for today.", code: "new_work_closed", reset_at: "2026-12-24T08:00:00Z" },
    NOW,
    { locale: "en-US", timeZone: "UTC" },
  );
  assert.match(message ?? "", /New uploads and interviews reopen tomorrow at 8:00\sAM UTC\.$/);
});

test("a busy refusal, a pause and ordinary errors read as intended", () => {
  assert.equal(
    usageRefusalMessage({ code: "ai_busy", reset_at: "2026-12-23T15:00:10Z" }),
    "Lots of people are interviewing right now. Please try again in a few seconds.",
  );
  assert.equal(
    usageRefusalMessage({ code: "ai_paused", detail: "AI features are paused on this site right now." }),
    "AI features are paused on this site right now.",
  );
  assert.equal(usageRefusalMessage({ detail: "Interview not found" }), undefined);
  assert.equal(usageRefusalMessage({ code: "x", detail: "Limit.", reset_at: "not a date" }), "Limit.");
});
