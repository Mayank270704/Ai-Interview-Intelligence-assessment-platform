/**
 * Content for the dark side of the login and signup pages.
 *
 * Login shows a decorative voice wave. Its bar heights come from a fixed
 * formula, never a random number, so the server and the browser render the same
 * markup and hydration has nothing to correct.
 *
 * Signup shows the public sample report's score and its tested resume claims,
 * taken from the sample data so they always match /sample.
 */

import type { ClaimVerification } from "../api/types.ts";
import { SUPPORTED_AFTER_CORRECTION, isSupportedAfterCorrection, isUntestedClaim } from "../interview/results.ts";

export const WAVE_BAR_COUNT = 46;
export const WAVE_COLOURS = ["#22d3ee", "#3b82f6", "#8b5cf6"] as const;

export interface WaveBar {
  /** Share of the wave's height, 0.18 to 1. */
  height: number;
  colour: string;
  /** Animation delay in seconds, so the bars don't move in step. */
  delay: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function mix(from: string, to: string, t: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  return `#${a
    .map((channel, i) => Math.round(channel + (b[i] - channel) * t).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** The colour at position t (0 to 1) along cyan, then blue, then violet. */
export function waveColour(t: number): string {
  const [cyan, blue, violet] = WAVE_COLOURS;
  const clamped = Math.min(1, Math.max(0, t));
  return clamped <= 0.5 ? mix(cyan, blue, clamped * 2) : mix(blue, violet, (clamped - 0.5) * 2);
}

/** A speech-like row of bars: overlapping waves, rounded to two decimals so every
 * runtime prints the same numbers. */
export function waveBars(count: number = WAVE_BAR_COUNT): WaveBar[] {
  return Array.from({ length: count }, (_, i) => {
    const shape =
      0.55 +
      0.25 * Math.sin(i * 0.9) +
      0.15 * Math.sin(i * 2.3 + 1) +
      0.1 * Math.cos(i * 0.37);
    const height = Math.round(Math.min(1, Math.max(0.18, shape)) * 100) / 100;
    return {
      height,
      colour: waveColour(count === 1 ? 0 : i / (count - 1)),
      delay: Math.round(((i * 7) % 11) * 0.11 * 100) / 100,
    };
  });
}

export type ClaimTone = "supported" | "corrected" | "uncertain" | "unsupported";

export interface ShowcaseClaim {
  text: string;
  label: string;
  tone: ClaimTone;
}

const STATUS_LABEL: Record<ClaimVerification["status"], string> = {
  supported: "Supported",
  uncertain: "Uncertain",
  unsupported: "Unsupported",
};

/** The claims the sample interview asked about, with the status the report gives each. */
export function showcaseClaims(verifications: readonly ClaimVerification[]): ShowcaseClaim[] {
  return verifications
    .filter((claim) => !isUntestedClaim(claim))
    .map((claim) =>
      isSupportedAfterCorrection(claim)
        ? { text: claim.claim_text, label: SUPPORTED_AFTER_CORRECTION, tone: "corrected" }
        : { text: claim.claim_text, label: STATUS_LABEL[claim.status], tone: claim.status },
    );
}

/** "Jordan Example (fictional)" becomes "Jordan Example": the caption says it in words. */
export function displayName(name: string): string {
  return name.replace(/\s*\(fictional\)\s*$/i, "").trim();
}
