import Link from "next/link";

import styles from "./auth.module.css";

/**
 * The two columns: the brand and the form on the white side, an example of the
 * product on the dark side. The dark side is context, not content: under 860px
 * it is not shown at all.
 */
export default function AuthFrame({ children, panel }: { children: React.ReactNode; panel: React.ReactNode }) {
  return (
    <>
      <div className={styles.formSide}>
        <Link href="/" className={styles.brand}>
          <span className={styles.brandMark} aria-hidden="true" />
          Interview Intelligence
        </Link>
        <div className={styles.formBody}>{children}</div>
      </div>
      <aside className={styles.darkSide} aria-label="Example">
        {panel}
      </aside>
    </>
  );
}
