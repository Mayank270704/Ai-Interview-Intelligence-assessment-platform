import type { CSSProperties } from "react";

import { normalizeScore } from "./scale";

/*
 * Scores are drawn as calibrated instruments, not gauges or donuts: a 0-100
 * track with ticks every 10, one cobalt fill, the figure printed beside it.
 * The visual instrument is hidden from assistive technology because the same
 * number is always present as text.
 *
 * No interpretive bands ("strong", "weak"): the backend defines none, so the
 * interface does not invent them.
 */

const TICKS = Array.from({ length: 11 });

function Track({ value, animate, index = 0 }: { value: number; animate: boolean; index?: number }) {
  return (
    <div className="scale-track">
      <div
        className={animate ? "scale-fill scale-fill--animate" : "scale-fill"}
        style={{ "--value": value, animationDelay: `${index * 50}ms` } as CSSProperties}
      />
    </div>
  );
}

interface ScoreScaleProps {
  value: number;
  /** What was measured, e.g. "Overall score" or "ATS readiness". */
  label: string;
  /** Fill on first appearance. Disabled automatically under reduced motion. */
  animate?: boolean;
}

export function ScoreScale({ value, label, animate = true }: ScoreScaleProps) {
  const score = normalizeScore(value);
  return (
    <div className="score-scale">
      <p className="score-scale__figure">
        {score}
        <small aria-hidden="true">/100</small>
        <span className="visually-hidden"> out of 100</span>
      </p>
      <div className="score-scale__instrument" aria-hidden="true">
        <Track value={score} animate={animate} />
        <div className="scale-ticks">
          {TICKS.map((_, index) => (
            <i key={index} />
          ))}
        </div>
        <div className="scale-axis">
          <span>0</span>
          <span>50</span>
          <span>100</span>
        </div>
      </div>
      <p className="score-scale__label">{label}</p>
    </div>
  );
}

export interface DimensionRow {
  label: string;
  value: number;
}

interface DimensionBarsProps {
  caption: string;
  /** Rubric order. Kept as given so every report reads the same way. */
  rows: readonly DimensionRow[];
  hideCaption?: boolean;
  animate?: boolean;
}

/** A meter list built on a real table, so the values are a table view too. */
export function DimensionBars({ caption, rows, hideCaption = false, animate = true }: DimensionBarsProps) {
  return (
    <table className="dimension-bars">
      <caption className={hideCaption ? "visually-hidden" : undefined}>{caption}</caption>
      <thead className="visually-hidden">
        <tr>
          <th scope="col">Dimension</th>
          <td />
          <th scope="col">Score out of 100</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => {
          const score = normalizeScore(row.value);
          return (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              {/* Purely visual and text-free; the figure cell carries the value. */}
              <td className="dimension-bars__bar">
                <Track value={score} animate={animate} index={index} />
              </td>
              <td className="dimension-bars__value">{score}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
