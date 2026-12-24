"use client";

import Link from "next/link";
import { useEffect, useRef, type ComponentProps } from "react";
import { loadAhead } from "@/lib/kept-pages";

/** How long the pointer or keyboard focus stays on a link before its page loads ahead: crossing it on the way elsewhere doesn't count. */
const INTENT_DELAY_MS = 100;

type IntentLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string };

/**
 * A link that loads a tab ahead once the pointer or keyboard focus rests on it, instead of as soon as it's on screen
 * (#626). Every page is dynamic (the root layout reads the session cookie), so loading one ahead has the server draw it: on
 * sight, Home's links made about 28 requests on every load, and again after every refresh, most of what a visitor cost on
 * Vercel (#601). A tab comes whole (#777), so the click that follows opens it as soon as it's there, with no second
 * request, and none at all goes out for one the router still has. Which pages count, and when, is in
 * `src/lib/kept-pages.ts`. A tap opens a page before it could load ahead.
 */
export function IntentLink({ href, onMouseEnter, onMouseLeave, onFocus, onBlur, onClick, ...props }: IntentLinkProps) {
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const pending = timer;
    return () => window.clearTimeout(pending.current);
  }, []);

  const cancel = () => window.clearTimeout(timer.current);
  const intend = () => {
    cancel();
    timer.current = window.setTimeout(() => loadAhead(href), INTENT_DELAY_MS);
  };

  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onMouseEnter={(event) => {
        onMouseEnter?.(event);
        intend();
      }}
      onMouseLeave={(event) => {
        onMouseLeave?.(event);
        cancel();
      }}
      onFocus={(event) => {
        onFocus?.(event);
        intend();
      }}
      onBlur={(event) => {
        onBlur?.(event);
        cancel();
      }}
      onClick={(event) => {
        onClick?.(event);
        cancel();
      }}
    />
  );
}
