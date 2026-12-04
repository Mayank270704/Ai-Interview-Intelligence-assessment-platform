"use client"; // Error boundaries must be Client Components.

import { useEffect } from "react";

import { Button, ButtonLink, EmptyState } from "@/components/ui";

/**
 * Fallback for an unexpected rendering error in any route. Next.js 16 passes
 * `retry` (re-fetch and re-render the segment), not the older `reset`.
 *
 * The error message is not shown: in production it is a generic digest, and
 * the interface's job here is to offer a way forward.
 */
export default function RouteError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="narrow">
      <EmptyState
        icon="alert"
        title="This page couldn't be displayed"
        headingLevel={1}
        actions={
          <>
            <Button icon="refresh" onClick={() => retry()}>
              Try again
            </Button>
            <ButtonLink href="/dashboard" variant="secondary">
              Go to your dashboard
            </ButtonLink>
          </>
        }
      >
        Something unexpected went wrong while loading it. Answers you have already submitted are saved,
        so trying again is safe.
      </EmptyState>
    </main>
  );
}
