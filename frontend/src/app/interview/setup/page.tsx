import type { Metadata } from "next";
import { Suspense } from "react";

import RequireAuth from "@/components/RequireAuth";
import { LoadingState } from "@/components/ui";

import InterviewSetupForm from "./InterviewSetupForm";

export const metadata: Metadata = {
  title: "Set up interview",
  robots: { index: false },
};

export default function InterviewSetupPage() {
  return (
    <RequireAuth>
      <Suspense
        fallback={
          <main className="narrow">
            <LoadingState label="Loading interview setup…" />
          </main>
        }
      >
        <InterviewSetupForm />
      </Suspense>
    </RequireAuth>
  );
}
