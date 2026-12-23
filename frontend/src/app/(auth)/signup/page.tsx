import type { Metadata } from "next";
import { Suspense } from "react";

import { SIGNUPS_OPEN } from "@/services/auth/signups";

import AuthFormSkeleton from "../AuthFormSkeleton";
import AuthFrame from "../AuthFrame";
import SignupPanel from "../SignupPanel";
import InviteOnly from "./InviteOnly";
import SignupForm from "./SignupForm";

export const metadata: Metadata = SIGNUPS_OPEN
  ? {
      title: "Sign up",
      description: "Create an account to upload your resume and practise adaptive AI interviews.",
    }
  : {
      title: "Get an invite",
      description: "Accounts are invite only for now. Read a full sample report without one.",
    };

export default function SignupPage() {
  // Both read ?next=, and useSearchParams needs a Suspense boundary.
  return (
    <AuthFrame panel={<SignupPanel />}>
      {SIGNUPS_OPEN ? (
        <Suspense fallback={<AuthFormSkeleton title="Create your account" />}>
          <SignupForm />
        </Suspense>
      ) : (
        <Suspense fallback={<AuthFormSkeleton title="Accounts are invite only for now" />}>
          <InviteOnly />
        </Suspense>
      )}
    </AuthFrame>
  );
}
