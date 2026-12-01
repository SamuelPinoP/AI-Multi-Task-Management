"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LogoMark } from "@/components/brand/logo-mark";
import { LegalLinks } from "@/components/legal";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { authPageHref } from "@/lib/auth-links";
import { cn } from "@/lib/cn";
import { startGuestWorkspace } from "@/lib/guest-start";
import type { GuestStartResult } from "@/lib/guest-start-core";
import { getPageUserId } from "@/lib/page-user";

/**
 * What a signed-out visitor sees on `/` (#460). With guest workspaces on, the browser asks for one
 * with sample content, then Home opens in it, with Log in in the guest profile, for a browser that has
 * signed in before too (#544). With them off, the page stays and offers sign-up and log-in, so `/`
 * never becomes a log-in wall: Google's sign-in branding needs a public home page that links the
 * privacy policy (#358). Scripts that never run here (the uptime check, link previews) see this page,
 * with a way to log in and the legal links, either way.
 */
export function GuestStart({ guests, signup }: { guests: boolean; signup: boolean }) {
  const [state, setState] = useState<"starting" | "stuck" | "ways-in">(guests ? "starting" : "ways-in");
  // A server action can't be called off, so when React's strict mode runs the effect twice, it asks once.
  const starting = useRef<Promise<GuestStartResult> | null>(null);

  useEffect(() => {
    if (!guests) return;
    // Reached from a page made for someone whose session has ended since: that page can't become the new
    // guest's (#611), so the start page opens afresh, made for no one, and starts there.
    if (getPageUserId()) {
      window.location.replace("/");
      return;
    }
    let current = true;
    starting.current ??= startGuestWorkspace(Intl.DateTimeFormat().resolvedOptions().timeZone);
    starting.current
      .then((result) => {
        // Started: the same answer drew Home for the new guest, which takes this page's place (#628).
        if (!current || "started" in result) return;
        // Signed in meanwhile in another tab: that session's Home, from the server.
        if (result.error === "signed-in") return window.location.replace("/");
        if (result.error === "rate-limited") return window.location.replace(authPageHref("login", { error: "rate-limited", retry: result.retryAfterSeconds }));
        // Switched off since the page was made: the same page without a guest workspace.
        if (result.error === "guest-disabled") return setState("ways-in");
        setState("stuck");
      })
      .catch(() => {
        if (current) setState("stuck");
      });
    return () => {
      current = false;
    };
  }, [guests]);

  const waysIn = state === "ways-in";

  return (
    <main className="grid flex-1 place-items-center px-4 py-16">
      <div className="grid w-full max-w-sm justify-items-center gap-4 text-center">
        <LogoMark className="h-12 w-12" />
        <div className="grid gap-1.5">
          <h1 className="text-2xl font-semibold tracking-tight">AI Multi</h1>
          <p className="text-sm text-muted">
            Tasks, notes, a calendar and team chat in one workspace.{waysIn ? null : " Try it without an account."}
          </p>
        </div>
        {waysIn ? (
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
            {signup ? (
              <Link href={authPageHref("signup")} className={cn(uiPrimaryButtonClass, "shine px-5 font-semibold max-sm:min-h-11")}>
                Sign up free
              </Link>
            ) : null}
            <Link href="/login" className={cn(signup ? uiButtonClass : uiPrimaryButtonClass, "px-5 font-semibold max-sm:min-h-11")}>
              Log in
            </Link>
          </div>
        ) : state === "stuck" ? (
          <div className="grid justify-items-center gap-3">
            <p className="text-sm">The guest workspace didn&apos;t start.</p>
            <button type="button" onClick={() => window.location.reload()} className={cn(uiButtonClass, "font-semibold")}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm text-muted">
            <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-accent motion-reduce:animate-none" />
            Setting up your workspace…
          </p>
        )}
        {waysIn ? null : (
          <>
            <noscript>
              <p className="text-sm">Turn on JavaScript to try AI Multi without an account.</p>
            </noscript>
            <p className="text-sm text-muted">
              Have an account?{" "}
              {/* Shown only while the workspace starts, so it isn't prefetched: that was two server requests for every new visitor (#601). */}
              <Link href="/login" prefetch={false} className="font-medium text-accent hover:underline">
                Log in
              </Link>
            </p>
          </>
        )}
        <LegalLinks className="justify-center" />
      </div>
    </main>
  );
}
