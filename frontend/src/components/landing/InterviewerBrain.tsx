"use client";

import { useState, type CSSProperties, type PointerEvent } from "react";

import {
  BRAIN_ACTIONS,
  CENTER,
  CORE_RADIUS,
  DEFAULT_ACTION,
  NODE,
  VIEW,
  announcement,
  brainView,
} from "./brain-model";
import { useInView } from "./motion";

function percent(value: number, total: number): string {
  return `${(value / total) * 100}%`;
}

export default function InterviewerBrain() {
  const { ref, inView } = useInView<HTMLElement>();
  const [selected, setSelected] = useState(DEFAULT_ACTION);
  // The live region speaks only on click or key press, never on hover. The
  // trailing space alternates so pressing the same action twice is announced.
  const [spoken, setSpoken] = useState({ text: "", count: 0 });

  const view = brainView(selected);

  const choose = (id: string) => setSelected(id);
  const press = (id: string) => {
    setSelected(id);
    setSpoken((previous) => ({ text: announcement(id), count: previous.count + 1 }));
  };
  const hover = (id: string) => (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse") {
      choose(id);
    }
  };

  return (
    <section className={`lp-section lp-dark ${inView ? "is-visible" : ""}`} ref={ref}>
      <div className="lp-shell" style={{ textAlign: "center" }}>
        <span className="lp-eyebrow">Interviewer brain</span>
        <h2 style={{ marginTop: 16 }}>
          The next question isn&apos;t predetermined.
        </h2>
        <p
          className="lp-statement-sub lp-grad-text"
          style={{ marginTop: 14, fontSize: "clamp(1.8rem, 3.6vw, 2.7rem)", fontWeight: 650 }}
        >
          It&apos;s decided.
        </p>

        <div className="lp-brain-wrap">
          <div className="lp-brain-stage">
            <svg
              className="lp-brain"
              viewBox={`0 0 ${VIEW.w} ${VIEW.h}`}
              aria-hidden="true"
              focusable="false"
            >
              <defs>
                <linearGradient
                  id="lpBrainGrad"
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1="0"
                  x2={VIEW.w}
                  y2={VIEW.h}
                >
                  <stop offset="0%" stopColor="#22d3ee" />
                  <stop offset="100%" stopColor="#a78bfa" />
                </linearGradient>
                <radialGradient id="lpBrainCore" cx="35%" cy="30%" r="80%">
                  <stop offset="0%" stopColor="#3b82f6" />
                  <stop offset="100%" stopColor="#6d28d9" />
                </radialGradient>
              </defs>

              {view.edges.map((edge) => (
                <g key={edge.id} className="lp-brain-edge" data-active={edge.active ? "true" : undefined}>
                  <line
                    className="lp-brain-edge-base"
                    x1={edge.from.x}
                    y1={edge.from.y}
                    x2={edge.to.x}
                    y2={edge.to.y}
                  />
                  <line
                    className="lp-brain-edge-lit"
                    pathLength={1}
                    x1={edge.from.x}
                    y1={edge.from.y}
                    x2={edge.to.x}
                    y2={edge.to.y}
                  />
                </g>
              ))}

              <g className="lp-brain-core">
                <circle cx={CENTER.x} cy={CENTER.y} r={CORE_RADIUS} />
                <text x={CENTER.x} y={CENTER.y - 4} textAnchor="middle">
                  INTERVIEWER
                </text>
                <text x={CENTER.x} y={CENTER.y + 15} textAnchor="middle">
                  BRAIN
                </text>
              </g>
            </svg>

            <div className="lp-brain-actions" role="group" aria-label="Interviewer actions">
              {view.nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className="lp-brain-node"
                  aria-pressed={node.active}
                  style={
                    {
                      "--x": percent(node.centre.x, VIEW.w),
                      "--y": percent(node.centre.y, VIEW.h),
                      "--w": percent(NODE.w, VIEW.w),
                      "--h": percent(NODE.h, VIEW.h),
                    } as CSSProperties
                  }
                  onPointerEnter={hover(node.id)}
                  onFocus={() => choose(node.id)}
                  onClick={() => press(node.id)}
                >
                  {node.id}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="lp-brain-caption">
          <div className="lp-brain-rows">
            {BRAIN_ACTIONS.map((action) => {
              const shown = action.id === view.row.action;
              return (
                <div
                  key={action.id}
                  className="lp-brain-chain"
                  data-shown={shown ? "true" : undefined}
                  aria-hidden={shown ? undefined : true}
                >
                  <span className="lp-brain-trigger">{action.trigger}</span>
                  <span className="lp-brain-arrow" aria-hidden="true">→</span>
                  <b>INTERVIEWER BRAIN</b>
                  <span className="lp-brain-arrow" aria-hidden="true">→</span>
                  <b data-accent="true">{action.id}</b>
                  {/* The last arrow travels with the question when the row wraps. */}
                  <span className="lp-brain-next">
                    <span className="lp-brain-arrow" aria-hidden="true">→</span>
                    <span className="lp-brain-question">“{action.question}”</span>
                  </span>
                </div>
              );
            })}
          </div>
          <p className="visually-hidden" role="status" aria-live="polite">
            {spoken.text}
            {spoken.count % 2 === 1 ? "\u00a0" : ""}
          </p>
          <p className="lp-note">
            Illustrative decision. The action taken depends on the evidence in the interview.
          </p>
        </div>
      </div>
    </section>
  );
}
