import type { Metadata } from "next";
import { Suspense } from "react";

import ResumeUploadView from "./ResumeUploadView";

export const metadata: Metadata = {
  title: "Upload resume",
  robots: { index: false },
};

export default function ResumeUploadPage() {
  // The view reads ?resumeId= to show a profile again; useSearchParams needs a
  // Suspense boundary.
  return (
    <Suspense fallback={null}>
      <ResumeUploadView />
    </Suspense>
  );
}
