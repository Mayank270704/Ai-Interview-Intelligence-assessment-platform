import type { Metadata } from "next";

import SampleReport from "./SampleReport";

export const metadata: Metadata = {
  title: "Sample interview report",
  description:
    "A complete interview report for a fictional candidate: five answers, from strong to wrong and corrected, scored by the real pipeline.",
};

/* Public and fully static: no sign-in, no API call, no AI call. */
export default function SamplePage() {
  return <SampleReport />;
}
