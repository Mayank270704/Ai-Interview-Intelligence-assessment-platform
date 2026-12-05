import type { Metadata } from "next";
import { Suspense } from "react";

import RequireAuth from "@/components/RequireAuth";
import { LoadingState } from "@/components/ui";

import InterviewTextSession from "./InterviewTextSession";

export const metadata: Metadata = {
  title: "Text interview",
  robots: { index: false },
};

export default function TextInterviewPage() {
  return (
    <RequireAuth>
      <Suspense
        fallback={
          <main className="narrow">
            <LoadingState label="Loading your interview…" />
          </main>
        }
      >
        <InterviewTextSession />
      </Suspense>
    </RequireAuth>
  );
}
