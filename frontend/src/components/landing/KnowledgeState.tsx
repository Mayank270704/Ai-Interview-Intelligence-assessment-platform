"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";

import styles from "./KnowledgeState.module.css";
import {
  ANSWERS,
  CENTER,
  CORE_RADIUS,
  DEFAULT_ANSWER,
  DEFAULT_SKILL,
  NODE,
  NO_EVIDENCE,
  NOT_TESTED,
  SKILLS,
  VIEW,
  answerAnnouncement,
  knowledgeView,
  skillAnnouncement,
  updatesText,
} from "./knowledge-model";
import { useInView } from "./motion";

function percent(value: number, total: number): string {
  return `${(value / total) * 100}%`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * A number that eases to its target: from zero the first time the section is
 * seen, then from wherever it is to each new value. It renders the target
 * before hydration and under reduced motion, so server and client agree and
 * the number is never wrong at rest. A new target cancels the running one, so
 * fast repeated clicks settle on the last value.
 */
function useEasedNumber(target: number, active: boolean): number {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  const entered = useRef(false);

  useEffect(() => {
    if (!active) {
      return;
    }
    const from = entered.current ? current.current : 0;
    const duration = entered.current ? 420 : 1000;
    entered.current = true;

    if (prefersReducedMotion() || from === target) {
      current.current = target;
      setShown(target);
      return;
    }

    let frame = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const value = Math.round(from + (target - from) * eased);
      current.current = value;
      setShown(value);
      if (progress < 1) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, active]);

  return shown;
}

function SkillValue({ value, active }: { value: number; active: boolean }) {
  return <>{useEasedNumber(value, active)}%</>;
}

export default function KnowledgeState() {
  const { ref, inView } = useInView<HTMLElement>();
  const [answer, setAnswer] = useState(DEFAULT_ANSWER);
  const [skill, setSkill] = useState(DEFAULT_SKILL);
  // The live region speaks only on click or key press, never on hover or
  // focus. The trailing space alternates so pressing the same button twice is
  // announced again.
  const [spoken, setSpoken] = useState({ text: "", count: 0 });

  const view = knowledgeView(answer, skill);

  const say = (text: string) => setSpoken((previous) => ({ text, count: previous.count + 1 }));
  const pressAnswer = (number: number) => {
    setAnswer(number);
    say(answerAnnouncement(number));
  };
  const choose = (id: string) => setSkill(id);
  const press = (id: string) => {
    setSkill(id);
    say(skillAnnouncement(answer, id));
  };
  const hover = (id: string) => (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse") {
      choose(id);
    }
  };

  return (
    <section className={`lp-section ${styles.section} ${inView ? "is-visible" : ""}`} ref={ref}>
      <div className="lp-shell">
        <span className="lp-eyebrow">Knowledge state</span>
        <h2 className={styles.title}>Watch your knowledge state evolve.</h2>
        <p className={`lp-lede ${styles.lede}`}>
          Every response becomes structured evidence of what the candidate knows, what requires
          verification, and where the interview should go next.
        </p>

        <div className={`${styles.card} ${inView ? styles.visible : ""}`}>
          <div className={styles.progress}>
            <span className={styles.progressCaption} aria-hidden="true">
              After answer
            </span>
            <div className={styles.answers} role="group" aria-label="Interview progress">
              {ANSWERS.map((item) => (
                <button
                  key={item.number}
                  type="button"
                  className={styles.answer}
                  aria-pressed={item.number === view.answer.number}
                  onClick={() => pressAnswer(item.number)}
                >
                  <span className={styles.answerWord}>After answer </span>
                  {item.number}
                </button>
              ))}
            </div>
          </div>

          {/* Every answer's line sits in the same grid cell, so the space is
              always as tall as the longest one and nothing jumps. */}
          <div className={styles.covered}>
            {ANSWERS.map((item) => {
              const shown = item.number === view.answer.number;
              return (
                <p
                  key={item.number}
                  className={styles.coveredLine}
                  data-shown={shown ? "true" : undefined}
                  aria-hidden={shown ? undefined : true}
                >
                  <span className={styles.coveredText}>{item.covered}</span>{" "}
                  <span className={styles.coveredUpdates}>Updated: {updatesText(item)}</span>
                </p>
              );
            })}
          </div>

          <div className={styles.stage}>
            <svg
              className={styles.map}
              viewBox={`0 0 ${VIEW.w} ${VIEW.h}`}
              aria-hidden="true"
              focusable="false"
            >
              <defs>
                <linearGradient
                  id="ksLineGrad"
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1="0"
                  x2={VIEW.w}
                  y2={VIEW.h}
                >
                  <stop offset="0%" stopColor="#22d3ee" />
                  <stop offset="48%" stopColor="#3b82f6" />
                  <stop offset="100%" stopColor="#8b5cf6" />
                </linearGradient>
                {/* White text sits on the core, so it uses the deeper gradient. */}
                <linearGradient id="ksCoreGrad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#0e7490" />
                  <stop offset="48%" stopColor="#2563eb" />
                  <stop offset="100%" stopColor="#7c3aed" />
                </linearGradient>
              </defs>

              {view.edges.map((edge) => (
                <line
                  key={edge.id}
                  className={styles.edge}
                  data-active={edge.active ? "true" : undefined}
                  data-tested={edge.tested ? "true" : undefined}
                  x1={edge.from.x}
                  y1={edge.from.y}
                  x2={edge.to.x}
                  y2={edge.to.y}
                  style={{ "--ks-w": edge.width, "--ks-o": edge.opacity } as CSSProperties}
                />
              ))}

              <g className={styles.core}>
                <circle cx={CENTER.x} cy={CENTER.y} r={CORE_RADIUS} />
                <text x={CENTER.x} y={CENTER.y + 5} textAnchor="middle">
                  Candidate
                </text>
              </g>
            </svg>

            <div className={styles.skills} role="group" aria-label="Skills">
              {view.skills.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.skill}
                  aria-pressed={item.active}
                  data-tested={item.tested ? "true" : undefined}
                  style={
                    {
                      "--x": percent(item.centre.x, VIEW.w),
                      "--y": percent(item.centre.y, VIEW.h),
                      "--w": percent(NODE.w, VIEW.w),
                      "--h": percent(NODE.h, VIEW.h),
                      "--v": item.value ?? 0,
                    } as CSSProperties
                  }
                  onPointerEnter={hover(item.id)}
                  onFocus={() => choose(item.id)}
                  onClick={() => press(item.id)}
                >
                  <span className={styles.skillName}>{item.id}</span>
                  {/* The bar with its value and the "not tested" text share one
                      grid cell, so the box keeps its size either way. */}
                  <span className={styles.meter}>
                    <span
                      className={styles.score}
                      data-shown={item.tested ? "true" : undefined}
                      aria-hidden={item.tested ? undefined : true}
                    >
                      <span className={styles.track}>
                        <span className={styles.fill} />
                      </span>
                      <span className={styles.value}>
                        <SkillValue value={item.value ?? 0} active={inView} />
                      </span>
                    </span>
                    <span
                      className={styles.untested}
                      data-shown={item.tested ? undefined : "true"}
                      aria-hidden={item.tested ? true : undefined}
                    >
                      {NOT_TESTED}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Each skill's reason and its "no evidence" text share one grid
              cell, so the panel never changes height. */}
          <div className={styles.panel}>
            {SKILLS.flatMap((item) =>
              [true, false].map((tested) => {
                const shown = item.id === view.panel.skill && tested === view.panel.tested;
                return (
                  <div
                    key={`${item.id}-${tested ? "tested" : "untested"}`}
                    className={styles.reason}
                    data-shown={shown ? "true" : undefined}
                    aria-hidden={shown ? undefined : true}
                  >
                    <span className={styles.reasonHead}>
                      <b className={styles.reasonSkill}>{item.id}</b>
                      <span
                        className={styles.reasonValue}
                        data-tested={tested ? "true" : undefined}
                      >
                        {tested ? (shown ? view.panel.value : "100%") : NOT_TESTED}
                      </span>
                    </span>
                    <span className={styles.reasonText}>{tested ? item.reason : NO_EVIDENCE}</span>
                  </div>
                );
              })
            )}
          </div>

          <p className="visually-hidden" role="status" aria-live="polite">
            {spoken.text}
            {spoken.count % 2 === 1 ? "\u00a0" : ""}
          </p>
        </div>

        <p className={`lp-note ${styles.note}`}>
          Representative concept map. Values illustrate how confidence accumulates during an
          interview and are not a record of a real candidate.
        </p>
      </div>
    </section>
  );
}
