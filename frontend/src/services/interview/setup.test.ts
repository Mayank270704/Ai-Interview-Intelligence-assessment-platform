import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_DIFFICULTY,
  DEFAULT_FORMAT,
  DIFFICULTIES,
  FORMATS,
  interviewRoomHref,
  objectiveSuggestions,
  recordingSupport,
  startErrorKind,
  startErrorMessage,
  MAX_OBJECTIVE_CHARS,
  validateObjective,
} from "./setup.ts";

const apiError = (status: number, message = "client message") => Object.assign(new Error(message), { status });

test("defaults match the previous setup form: medium difficulty, text format", () => {
  assert.equal(DEFAULT_DIFFICULTY, "medium");
  assert.equal(DEFAULT_FORMAT, "text");
});

test("offers exactly the backend's difficulty values and the three interview rooms", () => {
  assert.deepEqual(DIFFICULTIES.map((d) => d.value), ["easy", "medium", "hard"]);
  assert.deepEqual(FORMATS.map((f) => f.value), ["text", "voice", "video"]);
});

test("video is never described as analysing the picture", () => {
  const video = FORMATS.find((f) => f.value === "video")!;
  assert.match(video.description, /isn't analysed/);
});

test("objective: blank or whitespace-only is rejected, like the backend's NonBlankText", () => {
  assert.ok(validateObjective(""));
  assert.ok(validateObjective("   \n\t "));
  assert.equal(validateObjective("Backend engineer"), null);
});

test("objective: at most 300 characters, the backend's limit", () => {
  assert.equal(MAX_OBJECTIVE_CHARS, 300);
  assert.equal(validateObjective("a".repeat(300)), null);
  assert.equal(validateObjective(`  ${"a".repeat(300)}  `), null);
  assert.match(validateObjective("a".repeat(301)) ?? "", /300 characters or fewer/);
});

test("navigation address is unchanged: /interview/<format>?interviewId=<id>", () => {
  assert.equal(interviewRoomHref("text", "int-1"), "/interview/text?interviewId=int-1");
  assert.equal(interviewRoomHref("voice", "int-2"), "/interview/voice?interviewId=int-2");
  assert.equal(interviewRoomHref("video", "int-3"), "/interview/video?interviewId=int-3");
});

test("suggestions are only real job titles from the resume, deduplicated, at most three", () => {
  const exp = (position: string) => ({ company: "C", position, start_date: null, end_date: null, description: null });
  const profile = {
    experience: [exp("Senior Backend Engineer"), exp("senior backend engineer"), exp(" "), exp("Data Engineer"), exp("Intern"), exp("Analyst")],
  } as never;
  assert.deepEqual(objectiveSuggestions(profile), ["Senior Backend Engineer", "Data Engineer", "Intern"]);
  assert.deepEqual(objectiveSuggestions(null), []);
  assert.deepEqual(objectiveSuggestions({ experience: [] } as never), []);
});

test("recording support mirrors useMediaRecorder: MediaRecorder, mediaDevices and a MIME type", () => {
  const all = { hasMediaRecorder: true, hasMediaDevices: true, isTypeSupported: () => true };
  assert.deepEqual(recordingSupport(all), { text: true, voice: true, video: true });

  assert.deepEqual(recordingSupport({ ...all, hasMediaRecorder: false }), { text: true, voice: false, video: false });
  assert.deepEqual(recordingSupport({ ...all, hasMediaDevices: false }), { text: true, voice: false, video: false });

  const audioOnly = { ...all, isTypeSupported: (t: string) => t.startsWith("audio/") };
  assert.deepEqual(recordingSupport(audioOnly), { text: true, voice: true, video: false });

  const mp4Only = { ...all, isTypeSupported: (t: string) => t === "audio/mp4" || t === "video/mp4" };
  assert.deepEqual(recordingSupport(mp4Only), { text: true, voice: true, video: true });
});

test("start errors: resume problems, objective problems and retryable failures are told apart", () => {
  assert.equal(startErrorKind(apiError(404)), "resume");
  assert.equal(startErrorKind(apiError(403)), "resume");
  assert.equal(startErrorKind(apiError(400)), "resume");
  assert.equal(startErrorKind(apiError(422)), "objective");
  assert.equal(startErrorKind(apiError(502)), "retryable");
  assert.equal(startErrorKind(apiError(0)), "retryable");
  assert.match(startErrorMessage(apiError(502, "The AI service didn't respond in time.")), /first question couldn't be generated/);
  assert.equal(startErrorMessage(apiError(0, "Unable to reach the server.")), "Unable to reach the server.");
});

test("a server 422 always produces a visible message", () => {
  assert.match(startErrorMessage(apiError(422, "We couldn't process that file or request.")), /weren't accepted/);
});
