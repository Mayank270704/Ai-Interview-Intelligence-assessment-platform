"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { withNext } from "@/services/auth/redirect";
import { INVITE_EMAIL, inviteMailto } from "@/services/auth/signups";

import styles from "../auth.module.css";
import CopyAddress from "./CopyAddress";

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
        <a href={inviteMailto()} className={styles.secondaryButton}>
          Ask for an invite by email
        </a>
      </div>
      <CopyAddress address={INVITE_EMAIL} />

      <p className={styles.switch}>
        Already have an account? <Link href={withNext("/login", rawNext)}>Log in</Link>
      </p>
    </>
  );
}
