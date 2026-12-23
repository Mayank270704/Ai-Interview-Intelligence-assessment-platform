import type { CSSProperties } from "react";

import { waveBars } from "@/services/auth/showcase";

import styles from "./auth.module.css";

const BARS = waveBars();

/** Decorative: a voice wave between what the resume says and what is asked. */
export default function VoiceWave() {
  return (
    <div className={styles.wave} aria-hidden="true">
      {BARS.map((bar, index) => (
        <span
          key={index}
          className={styles.waveBar}
          style={
            {
              "--bar-height": `${bar.height * 100}%`,
              "--bar-colour": bar.colour,
              "--bar-delay": `${bar.delay}s`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
