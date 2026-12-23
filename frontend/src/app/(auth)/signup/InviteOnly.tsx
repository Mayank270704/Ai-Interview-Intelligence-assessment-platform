"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { INVITE_URL } from "@/services/auth/signups";
import { withNext } from "@/services/auth/redirect";

import styles from "../auth.module.css";

/** Signup while accounts are invite only: the sample report, or ask for an invite. */
export default function InviteOnly() {
  const rawNext = useSearchParams().get("next");

  return (
    <>
      <header className={styles.head}>
        <h1 className={styles.title}>Accounts are invite only for now</h1>
        <p className={styles.lede}>
          Each interview runs on a limited daily AI budget, so I&rsquo;m opening accounts a few at a time. You can
          read a full sample report without one.
        </p>
      </header>

      <div className={styles.buttons}>
        <Link href="/sample" className={styles.primaryButton}>
          Read the sample report
        </Link>
        <a href={INVITE_URL} className={styles.secondaryButton}>
          Ask for an invite on LinkedIn
        </a>
      </div>

      <p className={styles.switch}>
        Already have an account? <Link href={withNext("/login", rawNext)}>Log in</Link>
      </p>
    </>
  );
}
