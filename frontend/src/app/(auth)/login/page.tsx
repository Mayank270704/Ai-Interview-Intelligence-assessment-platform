import type { Metadata } from "next";
import { Suspense } from "react";

import AuthFormSkeleton from "../AuthFormSkeleton";
import AuthFrame from "../AuthFrame";
import LoginPanel from "../LoginPanel";
import LoginForm from "./LoginForm";

export const metadata: Metadata = {
  title: "Log in",
};

export default function LoginPage() {
  return (
    <AuthFrame panel={<LoginPanel />}>
      <Suspense fallback={<AuthFormSkeleton title="Welcome back" />}>
        <LoginForm />
      </Suspense>
    </AuthFrame>
  );
}
