"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { isCurrent, NEW_INTERVIEW_HREF, PRIMARY_NAV } from "@/components/shell/routes";
import { ButtonLink, Icon } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { SIGNUPS_OPEN, signupLinkLabel } from "@/services/auth/signups";

/**
 * Header navigation for the current auth state.
 *
 * The account menu is a plain disclosure (a button that shows a panel of
 * links), not an ARIA menu: Tab moves through it like any other content.
 * Log out sits apart from the navigation items, at the bottom of the panel.
 */
export default function HeaderNav() {
  const { status, user, logOut } = useAuth();
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback((returnFocus: boolean) => {
    setMenuOpen(false);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  // A route change closes the menu (a link inside it was followed).
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenu(true);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        closeMenu(false);
      }
    };
    // Tabbing out of the panel closes it, so it never hangs open behind focus.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        closeMenu(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [menuOpen, closeMenu]);

  if (status === "loading") {
    // Holds the header's height so nothing shifts when the session resolves.
    return <div className="app-nav" aria-hidden="true" />;
  }

  if (status === "anonymous") {
    return (
      <nav className="app-nav" aria-label="Account">
        <ButtonLink href="/login" variant="quiet" size="sm">
          Log in
        </ButtonLink>
        <ButtonLink href="/signup" size="sm">
          {signupLinkLabel(SIGNUPS_OPEN)}
        </ButtonLink>
      </nav>
    );
  }

  const handleLogOut = async () => {
    setSigningOut(true);
    // Resolves only after the server sign-out attempt and the local token and
    // session are cleared (and succeeds locally even if the server call fails).
    await logOut();
    // A full navigation, not router.push: a client-side push loses the race to
    // the protected page's route guard, which reacts to the signed-out state by
    // redirecting to /login?next=<this page>. replace() also drops this entry
    // from history and discards everything the old session held in memory.
    window.location.replace("/");
  };

  const email = user?.email ?? "Your account";

  return (
    <nav className="app-nav" aria-label="Main">
      <ul className="app-nav__links">
        {PRIMARY_NAV.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              className="app-nav__link"
              aria-current={isCurrent(pathname, item.href) ? "page" : undefined}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>

      <ButtonLink href={NEW_INTERVIEW_HREF} variant="secondary" size="sm" icon="plus">
        New interview
      </ButtonLink>

      <div className="account">
        <button
          ref={triggerRef}
          type="button"
          className="account__trigger"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="account__initial" aria-hidden="true">
            {(user?.email?.[0] ?? "?").toUpperCase()}
          </span>
          <span className="account__email">{email}</span>
          <span className="visually-hidden">Account</span>
          <Icon name="chevron-down" size={16} className="account__chevron" />
        </button>

        <div ref={panelRef} id={menuId} className="account__panel" hidden={!menuOpen}>
          <p className="account__who">
            Signed in as
            <span>{email}</span>
          </p>
          <ul className="account__links">
            {PRIMARY_NAV.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className="account__link"
                  aria-current={isCurrent(pathname, item.href) ? "page" : undefined}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="account__logout"
            onClick={handleLogOut}
            disabled={signingOut}
            aria-busy={signingOut || undefined}
          >
            <Icon name="logout" size={18} />
            {signingOut ? "Signing out…" : "Log out"}
          </button>
        </div>
      </div>
    </nav>
  );
}
