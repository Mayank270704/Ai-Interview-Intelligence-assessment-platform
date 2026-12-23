"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { Button, Notice, PasswordField, TextField } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { useValidatedField } from "@/hooks/useValidatedField";
import { authErrorMessage } from "@/services/auth/messages";
import { safeNextPath, withNext } from "@/services/auth/redirect";
import { SIGNUPS_OPEN } from "@/services/auth/signups";
import { validateEmail, validateLoginPassword } from "@/services/auth/validation";

import styles from "../auth.module.css";

export default function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("next");
  // Only an on-site path is honoured; anything else goes to the dashboard.
  const destination = safeNextPath(rawNext);
  const { status, logIn } = useAuth();

  const email = useValidatedField(validateEmail);
  const password = useValidatedField(validateLoginPassword);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (status === "authenticated") {
      router.replace(destination);
    }
  }, [status, destination, router]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const emailOk = email.check();
    const passwordOk = password.check();
    if (!emailOk || !passwordOk) {
      // Focus the first field that needs attention; its message is linked to it.
      (emailOk ? password : email).focus();
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      await logIn(email.value.trim(), password.value);
      // Stays in its loading state until the next page replaces this one.
      router.replace(destination);
    } catch (error) {
      setErrorMessage(authErrorMessage("login", error));
      setSubmitting(false);
    }
  };

  return (
    <>
      <header className={styles.head}>
        <h1 className={styles.title}>Welcome back</h1>
        <p className={styles.lede}>Log in and pick up your interview practice where you left it.</p>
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
          autoComplete="current-password"
          textToggle
          required
          disabled={submitting}
          error={password.error}
          {...password.inputProps}
        />

        {/* Notice is role="alert": announced once, when it appears. */}
        {errorMessage && (
          <div className={styles.notice}>
            <Notice tone="error" title="You're not logged in yet">
              {errorMessage}
            </Notice>
          </div>
        )}

        <div className={styles.actions}>
          <Button type="submit" block loading={submitting}>
            {submitting ? "Logging in…" : "Log in"}
          </Button>
        </div>
      </form>

      <p className={styles.switch}>
        New here?{" "}
        <Link href={withNext("/signup", rawNext)}>{SIGNUPS_OPEN ? "Create an account" : "Ask for an invite"}</Link>
      </p>
    </>
  );
}
