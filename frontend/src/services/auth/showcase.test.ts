import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { INVITE_URL, parseSignupsOpen, signupLinkLabel } from "./signups.ts";
import { WAVE_BAR_COUNT, WAVE_COLOURS, displayName, showcaseClaims, waveBars, waveColour } from "./showcase.ts";

const sample = JSON.parse(
  readFileSync(new URL("../../app/sample/sample-interview.json", import.meta.url), "utf-8"),
);

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf-8");
}

/* --- Signups flag ---------------------------------------------------------------- */

test("signups stay invite only unless NEXT_PUBLIC_SIGNUPS_OPEN is exactly true", () => {
  for (const value of [undefined, "", "false", "0", "yes", "1", "open"]) {
    assert.equal(parseSignupsOpen(value), false, String(value));
  }
  for (const value of ["true", "TRUE", " true "]) {
    assert.equal(parseSignupsOpen(value), true, value);
  }
});

test("the header offers an invite while signups are closed", () => {
  assert.equal(signupLinkLabel(false), "Get an invite");
  assert.equal(signupLinkLabel(true), "Sign up");
  assert.match(source("../../components/HeaderNav.tsx"), /signupLinkLabel\(SIGNUPS_OPEN\)/);
});

test("the invite link goes to the LinkedIn profile", () => {
  assert.equal(INVITE_URL, "https://www.linkedin.com/in/mayank-swaroop-nandan-a096aa327/");
});

/* --- Voice wave -------------------------------------------------------------------- */

test("the wave has 46 bars, the same on every render", () => {
  const first = waveBars();
  assert.equal(first.length, WAVE_BAR_COUNT);
  assert.equal(WAVE_BAR_COUNT, 46);
  assert.deepEqual(waveBars(), first);
  assert.doesNotMatch(source("./showcase.ts"), /Math\.random/);
  for (const bar of first) {
    assert.ok(bar.height >= 0.18 && bar.height <= 1, String(bar.height));
    assert.equal(Math.round(bar.height * 100) / 100, bar.height);
  }
  // Heights vary like speech, not a flat line.
  assert.ok(new Set(first.map((bar) => bar.height)).size > 20);
});

test("the wave runs cyan to blue to violet", () => {
  const bars = waveBars();
  assert.deepEqual(WAVE_COLOURS, ["#22d3ee", "#3b82f6", "#8b5cf6"]);
  assert.equal(bars[0].colour, "#22d3ee");
  assert.equal(bars.at(-1)?.colour, "#8b5cf6");
  assert.equal(waveColour(0.5), "#3b82f6");
});

test("the wave is hidden from assistive technology and still when motion is reduced", () => {
  assert.match(source("../../app/(auth)/VoiceWave.tsx"), /aria-hidden="true"/);
  const css = source("../../app/(auth)/auth.module.css");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.waveBar\s*\{\s*animation: none;/);
  assert.match(css, /\.wave\s*\{[^}]*height: 124px;/);
});

/* --- Sample report on the signup page ------------------------------------------------ */

test("the signup panel's claims come from the sample report, with the report's statuses", () => {
  const claims = showcaseClaims(sample.interview.knowledge_state.claim_verifications);
  assert.deepEqual(claims, [
    { text: "Reduced p95 API latency by 40% with a Redis cache", label: "Supported", tone: "supported" },
    {
      text: "Designed PostgreSQL transactions for the billing service",
      label: "Supported after correction",
      tone: "corrected",
    },
    { text: "Built an event-driven order pipeline", label: "Supported", tone: "supported" },
  ]);
  assert.equal(sample.assessment.overall_score, 77);
  const panel = source("../../app/(auth)/SignupPanel.tsx");
  assert.match(panel, /SAMPLE\.assessment\.overall_score/);
  assert.match(panel, /claim_verifications/);
  assert.doesNotMatch(panel, /\b77\b|Redis|PostgreSQL/);
});

test("claims never asked about are left out, and other statuses keep their words", () => {
  const claims = showcaseClaims([
    { claim_id: "a", claim_text: "A", status: "uncertain", confidence: "low", tested: true },
    { claim_id: "b", claim_text: "B", status: "unsupported", confidence: "low", tested: true },
    { claim_id: "c", claim_text: "C", status: "supported", confidence: "high", tested: false },
  ] as never);
  assert.deepEqual(
    claims.map((claim) => [claim.text, claim.label]),
    [
      ["A", "Uncertain"],
      ["B", "Unsupported"],
    ],
  );
});

test("the candidate is named as fictional in words, without the data's suffix", () => {
  assert.equal(displayName("Jordan Example (fictional)"), "Jordan Example");
  assert.match(source("../../app/(auth)/SignupPanel.tsx"), /is a fictional candidate\./);
});

/* --- The forms keep their behaviour ---------------------------------------------------- */

test("login and signup still validate, redirect to ?next= and show their errors", () => {
  for (const path of ["../../app/(auth)/login/LoginForm.tsx", "../../app/(auth)/signup/SignupForm.tsx"]) {
    const form = source(path);
    assert.match(form, /safeNextPath\(rawNext\)/, path);
    assert.match(form, /withNext\("\/(login|signup)", rawNext\)/, path);
    assert.match(form, /authErrorMessage\(/, path);
    assert.match(form, /loading=\{submitting\}/, path);
    assert.match(form, /<PasswordField[\s\S]*textToggle/, path);
    assert.match(form, /email\.check\(\)/, path);
  }
  assert.match(source("../../app/(auth)/signup/InviteOnly.tsx"), /withNext\("\/login", rawNext\)/);
});

test("login and signup show only their own brand, and keep the skip link and wake-up banner", () => {
  const layout = source("../../app/layout.tsx");
  assert.match(layout, /className="skip-link"/);
  assert.match(layout, /<ServerWakeBanner \/>/);
  assert.match(source("../../app/(auth)/AuthFrame.tsx"), /<Link href="\/" className=\{styles\.brand\}>/);
});
