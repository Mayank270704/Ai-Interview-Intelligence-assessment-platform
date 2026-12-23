"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button, ButtonLink, Icon, Notice, PasswordField, TextField } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { useValidatedField } from "@/hooks/useValidatedField";
import { authErrorMessage } from "@/services/auth/messages";
import { safeNextPath, withNext } from "@/services/auth/redirect";
import { PASSWORD_MIN, validateEmail, validateNewPassword } from "@/services/auth/validation";

import styles from "../auth.module.css";

export default function SignupForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("next");
  const destination = safeNextPath(rawNext);
  const { signUp } = useAuth();

  const email = useValidatedField(validateEmail);
  const password = useValidatedField(validateNewPassword);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmationFor, setConfirmationFor] = useState<string | null>(null);
  const confirmationHeadingRef = useRef<HTMLHeadingElement | null>(null);

  // The form is replaced by the confirmation; move focus with it so keyboard
  // and screen-reader users land on the news rather than on nothing.
  useEffect(() => {
    if (confirmationFor) {
      confirmationHeadingRef.current?.focus();
    }
  }, [confirmationFor]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const emailOk = email.check();
    const passwordOk = password.check();
    if (!emailOk || !passwordOk) {
      (emailOk ? password : email).focus();
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    const address = email.value.trim();

    try {
      const outcome = await signUp(address, password.value);
      if (outcome.emailConfirmationRequired) {
        setConfirmationFor(address);
        setSubmitting(false);
        return;
      }
      router.replace(destination);
    } catch (error) {
      setErrorMessage(authErrorMessage("signup", error));
      setSubmitting(false);
    }
  };

  if (confirmationFor) {
    return (
      <section className={styles.confirm} aria-labelledby="confirm-heading">
        <Icon name="status-supported" size={28} className={styles.confirmIcon} />
        <h1 id="confirm-heading" ref={confirmationHeadingRef} tabIndex={-1} className={styles.title}>
          Check your email
        </h1>
        <p>
          We sent a confirmation link to <strong>{confirmationFor}</strong>. Open it to activate your
          account, then log in.
        </p>
        <p className={styles.confirmHint}>
          It can take a few minutes to arrive. If it doesn&apos;t, check your spam folder.
        </p>
        <ButtonLink href={withNext("/login", rawNext)}>Go to log in</ButtonLink>
      </section>
    );
  }

  return (
    <>
      <header className={styles.head}>
        <h1 className={styles.title}>Create your account</h1>
        <p className={styles.lede}>
          Upload a resume, then practise interviews that ask about what you&rsquo;ve actually done.
        </p>
      </header>

      <form onSubmit={handleSubmit} noValidate>
        <TextField
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          disabled={submitting}
          error={email.error}
          {...email.inputProps}
        />
        <PasswordField
          id="password"
          label="Password"
          hint={`At least ${PASSWORD_MIN} characters.`}
          autoComplete="new-password"
          textToggle
          required
          disabled={submitting}
          error={password.error}
          {...password.inputProps}
        />

        {errorMessage && (
          <div className={styles.notice}>
            <Notice tone="error" title="Your account wasn't created">
              {errorMessage}
            </Notice>
          </div>
        )}

        <div className={styles.actions}>
          <Button type="submit" block loading={submitting}>
            {submitting ? "Creating account…" : "Create account"}
          </Button>
        </div>
      </form>

      <p className={styles.switch}>
        Already have an account? <Link href={withNext("/login", rawNext)}>Log in</Link>
      </p>
    </>
  );
}
