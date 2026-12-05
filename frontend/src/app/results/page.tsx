import type { Metadata } from "next";
import { Suspense } from "react";

import RequireAuth from "@/components/RequireAuth";
import { LoadingState } from "@/components/ui";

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
            <LoadingState label="Loading your interview report…" />
          </main>
        }
      >
        <ResultsSummary />
      </Suspense>
    </RequireAuth>
  );
}
