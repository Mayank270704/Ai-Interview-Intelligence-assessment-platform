"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { CONTENT_ID } from "./routes";

/**
 * Moves keyboard focus to the start of the page content after a client-side
 * navigation. Next.js announces the new page title but leaves focus on the
 * link that was activated, which may no longer exist; without this a keyboard
 * user starts the new page from wherever focus happened to fall.
 *
 * Keyed on the pathname only: a query-string change (the same page with a new
 * interviewId) is not a new page.
 */
export default function RouteFocus() {
  const pathname = usePathname();
  const firstRender = useRef(true);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const content = document.getElementById(CONTENT_ID);
    // Don't steal focus from something the new page focused on purpose.
    if (content && !content.contains(document.activeElement)) {
      content.focus({ preventScroll: true });
    }
  }, [pathname]);

  return null;
}
