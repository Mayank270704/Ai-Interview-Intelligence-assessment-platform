import type { Metadata } from "next";
import { Suspense } from "react";

import AuthFormSkeleton from "../AuthFormSkeleton";
import SignupForm from "./SignupForm";

export const metadata: Metadata = {
  title: "Sign up",
  description: "Create an account to upload your resume and practise adaptive AI interviews.",
};

export default function SignupPage() {
  // SignupForm reads ?next=, and useSearchParams needs a Suspense boundary.
  return (
    <Suspense fallback={<AuthFormSkeleton title="Create your account" />}>
      <SignupForm />
    </Suspense>
  );
}
