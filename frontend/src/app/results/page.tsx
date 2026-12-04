import type { Metadata } from "next";
import { Suspense } from "react";

import RequireAuth from "@/components/RequireAuth";

import ResultsSummary from "./ResultsSummary";

export const metadata: Metadata = {
  title: "Interview report",
  robots: { index: false },
};

export default function ResultsPage() {
  return (
    <RequireAuth>
      <Suspense
        fallback={
          <main className="narrow">
            <p className="progress-label">
              <span className="spinner" aria-hidden="true" />
              Loading…
            </p>
          </main>
        }
      >
        <ResultsSummary />
      </Suspense>
    </RequireAuth>
  );
}
