"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { getAccessToken, setAccessToken, setUnauthorizedHandler } from "@/services/api/client";
import type { CurrentUser } from "@/services/api/types";
import * as authService from "@/services/auth";
import { type SessionCheck, startSessionCheck } from "@/services/auth/session";

export type AuthStatus = "loading" | "authenticated" | "anonymous";

export interface SignUpOutcome {
  /** True when Supabase requires the address to be confirmed before a session is issued. */
  emailConfirmationRequired: boolean;
}

interface AuthContextValue {
  status: AuthStatus;
  user: CurrentUser | null;
  signUp: (email: string, password: string) => Promise<SignUpOutcome>;
  logIn: (email: string, password: string) => Promise<void>;
  logOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<CurrentUser | null>(null);
  // The start-up check of a stored token, while it is still running or retrying.
  const sessionCheck = useRef<SessionCheck | null>(null);

  useEffect(() => {
    if (!getAccessToken()) {
      setStatus("anonymous");
      return;
    }

    // Only a 401 signs the user out. While the server can't give an answer
    // (offline, 5xx, a cancelled request) the token is kept, the status stays
    // "loading", and the check is retried -- the route guard keeps waiting
    // rather than sending a still-signed-in user to the login page.
    const check = startSessionCheck({
      load: authService.getCurrentUser,
      onAuthenticated: (currentUser) => {
        setUser(currentUser);
        setStatus("authenticated");
      },
      onInvalid: () => {
        setAccessToken(null);
        setUser(null);
        setStatus("anonymous");
      },
      onUnavailable: (error, retryInMs) => {
        const status = error && typeof error === "object" && "status" in error ? error.status : "unknown";
        console.warn(
          `Couldn't verify the session (status ${String(status)}); still signed in, retrying in ${retryInMs / 1000}s.`
        );
      },
    });
    sessionCheck.current = check;

    const retryWhenOnline = () => check.retryNow();
    window.addEventListener("online", retryWhenOnline);

    return () => {
      window.removeEventListener("online", retryWhenOnline);
      check.cancel();
      sessionCheck.current = null;
    };
  }, []);

  useEffect(() => {
    // A token can expire while the tab is open; drop back to anonymous so the
    // route guards send the user to log in instead of looping on failed calls.
    setUnauthorizedHandler(() => {
      setUser(null);
      setStatus("anonymous");
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const signUp = useCallback(async (email: string, password: string): Promise<SignUpOutcome> => {
    const result = await authService.signUp(email, password);
    if (!result.session) {
      return { emailConfirmationRequired: true };
    }
    // A start-up check still retrying must not act on the new session.
    sessionCheck.current?.cancel();
    setAccessToken(result.session.access_token);
    setUser({ id: result.session.user_id, email: result.session.email });
    setStatus("authenticated");
    return { emailConfirmationRequired: false };
  }, []);

  const logIn = useCallback(async (email: string, password: string): Promise<void> => {
    const session = await authService.logIn(email, password);
    sessionCheck.current?.cancel();
    setAccessToken(session.access_token);
    setUser({ id: session.user_id, email: session.email });
    setStatus("authenticated");
  }, []);

  const logOut = useCallback(async (): Promise<void> => {
    try {
      await authService.logOut();
    } catch {
      // Signing out locally must succeed even if the server call fails.
    }
    sessionCheck.current?.cancel();
    setAccessToken(null);
    setUser(null);
    setStatus("anonymous");
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, signUp, logIn, logOut }),
    [status, user, signUp, logIn, logOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider.");
  }
  return context;
}
