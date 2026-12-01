"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type ComponentProps } from "react";

/** How long the pointer or keyboard focus stays on a link before its page is prefetched: crossing it on the way elsewhere doesn't count. */
const INTENT_DELAY_MS = 100;

type IntentLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string };

/**
 * A link that prefetches its page once the pointer or keyboard focus rests on it, instead of as soon as
 * it's on screen (#626). Every page is dynamic (the root layout reads the session cookie), so a prefetch
 * is two server requests that render the page down to its loading screen: on sight, Home's links made
 * about 28 on every load, and again after every refresh, most of what a visitor cost on Vercel (#601).
 * `router.prefetch()` is Next's own way to prefetch on intent (its prefetching guide) and fetches what a
 * link in view would, once until it goes stale. A tap opens the page before a prefetch could finish, and
 * Next doesn't wait for one still loading, so the click cancels a prefetch that hasn't started.
 */
export function IntentLink({ href, onMouseEnter, onMouseLeave, onFocus, onBlur, onClick, ...props }: IntentLinkProps) {
  const router = useRouter();
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const pending = timer;
    return () => window.clearTimeout(pending.current);
  }, []);

  const cancel = () => window.clearTimeout(timer.current);
  const intend = () => {
    cancel();
    // Like <Link>, nothing is prefetched in development, where it would compile the page.
    if (process.env.NODE_ENV === "production") timer.current = window.setTimeout(() => router.prefetch(href), INTENT_DELAY_MS);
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
