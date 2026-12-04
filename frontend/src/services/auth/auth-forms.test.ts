import assert from "node:assert/strict";
import { test } from "node:test";

import { authErrorMessage } from "./messages.ts";
import { validateEmail, validateLoginPassword, validateNewPassword } from "./validation.ts";

/** Shaped like the API client's ApiError: an Error with a numeric status. */
function apiError(status: number, message = "client message"): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

test("email: empty and malformed values explain the fix", () => {
  assert.equal(validateEmail(""), "Enter your email address.");
  assert.equal(validateEmail("   "), "Enter your email address.");
  assert.match(validateEmail("alex") ?? "", /name@example\.com/);
  assert.match(validateEmail("alex@example") ?? "", /name@example\.com/);
  assert.match(validateEmail("a b@example.com") ?? "", /name@example\.com/);
});

test("email: ordinary addresses pass, surrounding spaces are tolerated", () => {
  assert.equal(validateEmail("alex@example.com"), null);
  assert.equal(validateEmail("  alex.candidate+test@sub.example.co.uk "), null);
});

test("login password: only presence and the API maximum are checked", () => {
  assert.equal(validateLoginPassword(""), "Enter your password.");
  assert.equal(validateLoginPassword("x"), null);
  assert.notEqual(validateLoginPassword("x".repeat(129)), null);
});

test("new password: mirrors the API's 8 to 128 rule and says how far off it is", () => {
  assert.equal(validateNewPassword(""), "Create a password.");
  assert.equal(validateNewPassword("short"), "Use at least 8 characters. You have 5.");
  assert.equal(validateNewPassword("12345678"), null);
  assert.equal(validateNewPassword("x".repeat(128)), null);
  assert.equal(validateNewPassword("x".repeat(129)), "Use at most 128 characters.");
});

test("a wrong password never reads as an expired session or a server fault", () => {
  for (const status of [400, 401]) {
    const message = authErrorMessage("login", apiError(status, "Your session has expired. Please sign in again."));
    assert.match(message, /don't match an account/);
    assert.doesNotMatch(message, /session|our end/i);
  }
});

test("signup: an existing address and a rejected payload get distinct guidance", () => {
  assert.match(authErrorMessage("signup", apiError(400)), /log in instead/);
  assert.match(authErrorMessage("signup", apiError(422)), /8 to 128 characters/);
});

test("a 502 talks about the sign-in service, not the AI service", () => {
  assert.match(authErrorMessage("login", apiError(502, "The AI service didn't respond in time.")), /sign-in service/);
});

test("network, rate-limit and outage messages from the client pass through", () => {
  assert.equal(authErrorMessage("login", apiError(0, "Unable to reach the server.")), "Unable to reach the server.");
  assert.equal(authErrorMessage("signup", apiError(429, "Too many attempts. Please wait and try again.")), "Too many attempts. Please wait and try again.");
  assert.equal(authErrorMessage("login", apiError(503, "Authentication is not configured.")), "Authentication is not configured.");
});

test("non-API failures still produce a message", () => {
  assert.equal(authErrorMessage("login", new Error("boom")), "boom");
  assert.match(authErrorMessage("login", "not an error"), /Try again/);
});
