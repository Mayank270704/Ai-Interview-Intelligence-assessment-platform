"use client";

import { useState, type CSSProperties, type PointerEvent } from "react";

import { useInView } from "./motion";
import styles from "./Statement.module.css";
import { DEFAULT_VERB, STATEMENT_VERBS, announcement } from "./statement-model";

export default function Statement() {
  const { ref, inView } = useInView<HTMLElement>();
  const [selected, setSelected] = useState(DEFAULT_VERB);
  // The live region speaks only on click or key press, never on hover or focus.
  // The trailing space alternates so pressing the same pill twice is announced.
  const [spoken, setSpoken] = useState({ text: "", count: 0 });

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
    <section
      className={`lp-section lp-statement ${styles.statement} ${inView ? "is-visible" : ""}`}
      ref={ref}
      id="platform"
    >
      <div className="lp-shell">
        <h2>Not another question bank.</h2>
        <p className="lp-statement-sub">
          An interview system that listens, reasons, adapts and evaluates.
        </p>

        <div
          className={`${styles.verbs} ${inView ? styles.visible : ""}`}
          role="group"
          aria-label="What the interviewer does"
        >
          {STATEMENT_VERBS.map((verb, index) => (
            <button
              key={verb.id}
              type="button"
              className={styles.verb}
              aria-pressed={verb.id === selected}
              style={{ "--i": index } as CSSProperties}
              onPointerEnter={hover(verb.id)}
              onFocus={() => choose(verb.id)}
              onClick={() => press(verb.id)}
            >
              {verb.id}
            </button>
          ))}
        </div>

        {/* Every line sits in the same grid cell, so the space is always as tall
            as the longest one and the page never jumps when the pill changes. */}
        <div className={styles.lines}>
          {STATEMENT_VERBS.map((verb) => {
            const shown = verb.id === selected;
            return (
              <p
                key={verb.id}
                className={styles.line}
                data-shown={shown ? "true" : undefined}
                aria-hidden={shown ? undefined : true}
              >
                {verb.line}
              </p>
            );
          })}
        </div>
        <p className="visually-hidden" role="status" aria-live="polite">
          {spoken.text}
          {spoken.count % 2 === 1 ? "\u00a0" : ""}
        </p>

        <p className={`lp-lede ${styles.closing}`}>Every answer changes what happens next.</p>
      </div>
    </section>
  );
}
