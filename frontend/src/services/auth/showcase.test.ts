import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  INVITE_BODY,
  INVITE_EMAIL,
  INVITE_SUBJECT,
  inviteMailto,
  parseSignupsOpen,
  signupLinkLabel,
} from "./signups.ts";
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

test("the invite request is an email with the subject and body filled in", () => {
  assert.equal(INVITE_EMAIL, "mayanknandan27@gmail.com");
  assert.equal(INVITE_SUBJECT, "Invite request: Interview Intelligence");
  assert.equal(INVITE_BODY, "Hi Mayank, I'd like to try Interview Intelligence.\nMy name:\nWhy I'd like to try it:");
  assert.equal(
    inviteMailto(),
    "mailto:mayanknandan27@gmail.com" +
      "?subject=Invite%20request%3A%20Interview%20Intelligence" +
      "&body=Hi%20Mayank%2C%20I'd%20like%20to%20try%20Interview%20Intelligence.%0D%0AMy%20name%3A%0D%0AWhy%20I'd%20like%20to%20try%20it%3A",
  );
});

test("the mailto link decodes back to exactly the subject and body", () => {
  const url = new URL(inviteMailto());
  assert.equal(url.protocol, "mailto:");
  assert.equal(url.pathname, INVITE_EMAIL);
  const query = new URLSearchParams(url.search);
  assert.equal(query.get("subject"), INVITE_SUBJECT);
  assert.equal(query.get("body"), INVITE_BODY.replace(/\n/g, "\r\n"));
  // Spaces are %20: "+" means a literal plus in a mailto: link.
  assert.doesNotMatch(inviteMailto(), /\+/);
  // Characters that would break the query are encoded in the values.
  const tricky = inviteMailto("a@example.com", "A & B = C?", "x#y\nz");
  assert.equal(tricky, "mailto:a@example.com?subject=A%20%26%20B%20%3D%20C%3F&body=x%23y%0D%0Az");
});

test("the signup page uses the address constant, offers a copy fallback, and no longer links to LinkedIn", () => {
  const page = source("../../app/(auth)/signup/InviteOnly.tsx");
  assert.match(page, /href=\{inviteMailto\(\)\}/);
  assert.match(page, />\s*Ask for an invite by email\s*</);
  assert.match(page, /<CopyAddress address=\{INVITE_EMAIL\} \/>/);
  assert.doesNotMatch(page, /@gmail\.com|linkedin/i);
  assert.doesNotMatch(source("./signups.ts"), /linkedin/i);

  const copy = source("../../app/(auth)/signup/CopyAddress.tsx");
  assert.match(copy, /Or write to/);
  assert.match(copy, /navigator\.clipboard\.writeText\(address\)/);
  assert.match(copy, /"Copied" : "Copy"/);
  // Screen readers hear the result, and the button names what it copies.
  assert.match(copy, /role="status" aria-live="polite"/);
  assert.match(copy, /Email address copied\./);
  assert.match(copy, /<span className="visually-hidden"> email address<\/span>/);
  assert.match(copy, /type="button"/);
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
