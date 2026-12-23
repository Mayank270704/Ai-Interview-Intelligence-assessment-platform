"use client";

import { useEffect, useRef, useState } from "react";

import styles from "./AdaptivePipeline.module.css";
import {
  PINNED_QUERY,
  PIPELINE_STEPS,
  REDUCED_QUERY,
  fillFromMarker,
  fillFromProgress,
  pinnedProgress,
  progressForStep,
  stepFromFill,
  stepState,
} from "./pipeline-model";

const FEATURES = [
  {
    title: "Dynamic Question Generation",
    body: "Questions are generated from candidate context and previous evidence—not a static question bank.",
  },
  {
    title: "Adaptive Difficulty",
    body: "Interview difficulty responds to demonstrated performance.",
  },
  {
    title: "Interviewer Brain",
    body: "The system can deepen, clarify, challenge, investigate claims, explore related concepts, or change direction.",
  },
  {
    title: "Knowledge State",
    body: "Candidate understanding evolves throughout the interview.",
  },
];

/** Used until the site header has been measured. */
const HEADER_FALLBACK = 64;

function stepNumber(index: number): string {
  return String(index + 1).padStart(2, "0");
}

export default function AdaptivePipeline() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const storyRefs = useRef<(HTMLDivElement | null)[]>([]);
  const headerRef = useRef(HEADER_FALLBACK);
  // Starts on step 1 on the server and the client alike. Only a change of
  // step re-renders; the line's fill is written straight to a CSS variable.
  const [step, setStep] = useState(0);

  useEffect(() => {
    const section = sectionRef.current;
    const track = trackRef.current;
    const panel = panelRef.current;
    const list = listRef.current;
    if (!section || !track || !panel || !list) {
      return;
    }

    const pinned = window.matchMedia(PINNED_QUERY);
    const reduced = window.matchMedia(REDUCED_QUERY);
    const nav = document.querySelector<HTMLElement>(".lp-nav");
    let header = -1;
    let fill = -1;
    let frame: number | null = null;
    let listening = false;
    // The header shrinks over a short transition once the page scrolls; follow
    // it to its final height even after scrolling stops.
    const navResize =
      nav && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => schedule()) : null;

    // The pinned panel sits just below the sticky site header.
    const measureHeader = () => {
      const height = nav ? nav.offsetHeight : HEADER_FALLBACK;
      if (height !== header) {
        header = height;
        headerRef.current = height;
        section.style.setProperty("--pl-header", `${height}px`);
      }
      return height;
    };

    const update = () => {
      frame = null;
      const top = measureHeader();
      if (reduced.matches) {
        return;
      }

      let nextFill: number;
      if (pinned.matches) {
        // Progress runs from the track's top reaching the top of the screen
        // (where the header link lands) until the panel lets go.
        const box = track.getBoundingClientRect();
        const progress = pinnedProgress(-box.top, box.height - panel.offsetHeight - top);
        nextFill = fillFromProgress(progress);
      } else {
        // Unpinned: the line follows the middle of the screen down the list.
        const nodes = list.querySelectorAll<HTMLElement>("[data-node]");
        const centre = (node: HTMLElement) => {
          const box = node.getBoundingClientRect();
          return box.top + box.height / 2;
        };
        nextFill = fillFromMarker(
          window.innerHeight / 2,
          centre(nodes[0]),
          centre(nodes[nodes.length - 1])
        );
      }

      // The step follows the line as drawn, so a number lights exactly when
      // the line touches it, even at a sub-pixel boundary.
      const rounded = Math.round(nextFill * 1000) / 1000;
      const nextStep = stepFromFill(rounded);
      if (rounded !== fill) {
        fill = rounded;
        list.style.setProperty("--pl-fill", String(rounded));
      }
      setStep(nextStep);
    };

    const schedule = () => {
      frame ??= requestAnimationFrame(update);
    };

    const start = () => {
      if (!listening) {
        listening = true;
        window.addEventListener("scroll", schedule, { passive: true });
        window.addEventListener("resize", schedule, { passive: true });
        if (nav) {
          navResize?.observe(nav);
        }
      }
      schedule();
    };
    const stop = () => {
      if (listening) {
        listening = false;
        window.removeEventListener("scroll", schedule);
        window.removeEventListener("resize", schedule);
        navResize?.disconnect();
      }
    };

    pinned.addEventListener("change", schedule);
    reduced.addEventListener("change", schedule);

    // The scroll listener exists only while the section is on screen.
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === "undefined") {
      start();
    } else {
      observer = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (entry.isIntersecting) {
          start();
        } else {
          stop();
          // Settle on the first or last step after a jump past the section.
          schedule();
        }
      });
      observer.observe(section);
    }
    measureHeader();

    return () => {
      observer?.disconnect();
      stop();
      pinned.removeEventListener("change", schedule);
      reduced.removeEventListener("change", schedule);
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, []);

  /** Scroll the page to where a step is shown. Focus stays on the button. */
  const goTo = (index: number) => {
    const track = trackRef.current;
    const panel = panelRef.current;
    const list = listRef.current;
    if (!track || !panel || !list) {
      return;
    }

    if (window.matchMedia(REDUCED_QUERY).matches) {
      // Everything is already shown as a list: mark the step and bring its
      // part of the story into view, without animation.
      setStep(index);
      storyRefs.current[index]?.scrollIntoView({ block: "nearest", behavior: "auto" });
      return;
    }

    if (window.matchMedia(PINNED_QUERY).matches) {
      const trackTop = window.scrollY + track.getBoundingClientRect().top;
      const distance = track.offsetHeight - panel.offsetHeight - headerRef.current;
      const target = trackTop + progressForStep(index) * distance;
      window.scrollTo({ top: Math.round(target), behavior: "smooth" });
      return;
    }

    const node = list.querySelectorAll<HTMLElement>("[data-node]")[index];
    if (!node) {
      return;
    }
    const box = node.getBoundingClientRect();
    // Put the step's number just past the middle of the screen, where the
    // line reaches it.
    const target = window.scrollY + box.top + box.height / 2 - window.innerHeight / 2 + 2;
    window.scrollTo({ top: Math.max(0, Math.round(target)), behavior: "smooth" });
  };

  return (
    <section
      className={`lp-section lp-section--tint ${styles.section}`}
      ref={sectionRef}
      id="how-it-works"
    >
      <div className={styles.track} ref={trackRef}>
        <div className={styles.panel} ref={panelRef}>
          <div className={`lp-shell ${styles.grid}`}>
            <div className={styles.head}>
              <span className="lp-eyebrow">Adaptive interviewing</span>
              <h2 className={styles.title}>Interviews that think.</h2>
              <p className={`lp-lede ${styles.lede}`}>
                Each turn is a decision, not a lookup. The system reads the answer, updates what it
                believes about the candidate, and chooses where the interview goes next.
              </p>
            </div>

            <div className={styles.flow}>
              <span className="lp-eyebrow">Interview loop</span>
              <div className={styles.listWrap} ref={listRef}>
                <span className={styles.line} aria-hidden="true" />
                <ol className={styles.list} aria-label="Interview loop">
                  {PIPELINE_STEPS.map((item, index) => (
                    <li key={item.label} className={styles.item}>
                      <button
                        type="button"
                        className={styles.step}
                        data-state={stepState(index, step)}
                        aria-current={index === step ? "step" : undefined}
                        onClick={() => goTo(index)}
                      >
                        <span className={styles.node} data-node="" aria-hidden="true">
                          {index + 1}
                        </span>
                        <span className={styles.stepText}>
                          <span className={styles.label}>{item.label}</span>
                          <span className={styles.sub}>{item.sub}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            </div>

            <div className={styles.storyArea}>
              {/* The visible story shows one step at a time, so screen readers
                  get all of it from the list below instead. */}
              <div className={styles.story} aria-hidden="true">
                {PIPELINE_STEPS.map((item, index) => (
                  <div
                    key={item.label}
                    className={styles.storyItem}
                    data-shown={index === step ? "true" : undefined}
                    ref={(node) => {
                      storyRefs.current[index] = node;
                    }}
                  >
                    <p className={styles.kicker}>
                      <span className={styles.kickerNumber}>{stepNumber(index)}</span>
                      {item.label}
                    </p>
                    {item.kind === "decision" ? (
                      <p className={styles.storyText}>
                        <b className={styles.decision}>{item.story}</b>
                      </p>
                    ) : (
                      <p className={styles.storyText} data-kind={item.kind}>
                        {item.story}
                      </p>
                    )}
                  </div>
                ))}
              </div>
              <ol className="visually-hidden" aria-label="Illustrative example, step by step">
                {PIPELINE_STEPS.map((item) => (
                  <li key={item.label}>
                    {item.label}: {item.story}
                  </li>
                ))}
              </ol>
              <p className={`lp-note ${styles.note}`}>
                Illustrative example. The real path depends on the evidence in each interview.
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className={`lp-shell ${styles.features}`}>
        {FEATURES.map((feature) => (
          <div className="lp-feature" key={feature.title}>
            <h3>{feature.title}</h3>
            <p>{feature.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
