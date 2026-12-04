"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import BrandMark from "@/components/BrandMark";
import HeaderNav from "@/components/HeaderNav";
import { shellVariantFor } from "@/components/shell/routes";
import { useAuth } from "@/context/AuthContext";

/**
 * The application header.
 *
 * The landing page ships its own navigation, so this steps aside there. In the
 * interview room it shrinks to the brand alone: no navigation or account menu
 * to misclick mid-session. The session's own controls live in the page.
 */
export default function SiteHeader() {
  const pathname = usePathname();
  const { status } = useAuth();
  const variant = shellVariantFor(pathname);

  if (variant === "none") {
    return null;
  }

  // Signed-out visitors go home; sending them to /dashboard would only bounce
  // them through the login redirect.
  const brandHref = status === "authenticated" ? "/dashboard" : "/";

  return (
    <header className="app-header" data-variant={variant}>
      <div className="app-header__inner">
        <Link href={brandHref} className="app-brand">
          <BrandMark size={24} />
          <span className="app-brand__name">Interview Intelligence</span>
        </Link>
        {variant === "app" && <HeaderNav />}
      </div>
    </header>
  );
}
