import type { Metadata } from "next";
import { Suspense } from "react";

import AuthFormSkeleton from "../AuthFormSkeleton";
import LoginForm from "./LoginForm";

export const metadata: Metadata = {
  title: "Log in",
};

export default function LoginPage() {
  return (
    <Suspense fallback={<AuthFormSkeleton title="Log in" />}>
      <LoginForm />
    </Suspense>
  );
}
