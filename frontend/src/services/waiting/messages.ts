/**
 * What to say while a slow request is running.
 *
 * None of these requests can report how far they have got, so the messages are
 * chosen by elapsed time only: they say what the server is doing, how long that
 * normally takes, and, once it runs long, what the candidate can do. They never
 * claim progress that hasn't been measured.
 */

export type SlowStep = "upload" | "start" | "answer" | "finish" | "assessment";

interface Stage {
  /** Seconds since the request started. */
  after: number;
  text: string;
}

const STAGES: Record<SlowStep, readonly Stage[]> = {
  upload: [
    { after: 0, text: "Uploading your resume." },
    { after: 3, text: "Reading your resume with Google Gemini. This usually takes under a minute." },
    { after: 45, text: "Still reading. Long resumes take longer, and so do busy periods." },
    {
      after: 100,
      text: "This is taking longer than usual. If nothing changes in another minute, reload the page and upload again.",
    },
  ],
  start: [
    { after: 0, text: "Preparing your first question from your resume." },
    { after: 15, text: "Still preparing. Busy periods can take up to a minute." },
    {
      after: 60,
      text: "This is taking longer than usual. If nothing changes soon, reload the page and start again.",
    },
  ],
  answer: [
    { after: 0, text: "Sending your answer." },
    {
      after: 2,
      text: "Analysing your answer and choosing the next question. This usually takes under half a minute.",
    },
    { after: 30, text: "Still working. Busy periods can take up to a minute." },
    {
      after: 75,
      text: "This is taking longer than usual. Your answer stays in the box, so nothing is lost if you need to submit it again.",
    },
  ],
  finish: [
    { after: 0, text: "Sending your last answer." },
    {
      after: 2,
      text: "Analysing your last answer and preparing your report. This usually takes under a minute.",
    },
    { after: 60, text: "Still preparing your report. Your answers are saved." },
  ],
  assessment: [
    { after: 0, text: "Preparing your assessment. This usually takes under half a minute." },
    { after: 30, text: "Still preparing. Busy periods can take up to a minute." },
    {
      after: 90,
      text: "This is taking longer than usual. Your interview is saved: if this doesn't finish, you can try again from your results.",
    },
  ],
};

export function waitingMessage(step: SlowStep, elapsedSeconds: number): string {
  const stages = STAGES[step];
  let current = stages[0];
  for (const stage of stages) {
    if (elapsedSeconds >= stage.after) {
      current = stage;
    }
  }
  return current.text;
}

/** 0:07, 1:05. */
export function formatElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}
