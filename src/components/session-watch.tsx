"use client";

import { UserRound } from "lucide-react";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { uiButtonClass } from "@/components/ui";
import { PAGE_USER_HEADER } from "@/lib/auth-constants";
import { cn } from "@/lib/cn";
import { noticeRequest } from "@/lib/kept-pages";
import { LIVE_TAB_HEADER } from "@/lib/live-updates-core";
import { liveTabId } from "@/lib/live-updates";
import { pageAfterGuestLogin } from "@/lib/login-core";
import { getPageUserId, setPageUserId } from "@/lib/page-user";
import {
  isOwnApiRequest,
  readAnnouncement,
  SESSION_CHANNEL,
  SESSION_NOTICE_TEXT,
  sessionNotice,
  type PageUser,
  type SessionAnnouncement,
  type SessionNotice,
} from "@/lib/session-watch-core";

// What the banner says. Who this page was made for, which its requests to the API say, is in @/lib/page-user.
let notice: SessionNotice | null = null;
const noticeListeners = new Set<() => void>();

function setNotice(next: SessionNotice | null) {
  if (next === notice) return;
  notice = next;
  for (const listener of noticeListeners) listener();
}

function subscribeNotice(listener: () => void) {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

/**
 * The headers saying who the page was made for, and which tab sends it (so the live hint its change causes
 * isn't refreshed here again, #496), for a request to `url` that doesn't go through fetch.
 */
export function pageUserHeadersFor(url: string): Record<string, string> {
  const pageUserId = getPageUserId();
  return pageUserId && isOwnApiRequest(url, window.location.href) ? { [PAGE_USER_HEADER]: pageUserId, [LIVE_TAB_HEADER]: liveTabId() } : {};
}

/** Adds the page's user and tab to every fetch of this site's API, and says which ones ask for a page or change something (#777). Returns the undo. */
function sendPageUserWithFetch() {
  const original = window.fetch;
  const send: typeof window.fetch = (input, init) => {
    const extra = pageUserHeadersFor(input instanceof Request ? input.url : String(input));
    if (!extra[PAGE_USER_HEADER]) return original.call(window, input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    for (const [name, value] of Object.entries(extra)) headers.set(name, value);
    return original.call(window, input, { ...init, headers });
  };
  const withPageUser: typeof window.fetch = (input, init) => {
    const answered = noticeRequest(input, init);
    const answer = send(input, init);
    if (answered) void answer.then(answered, answered);
    return answer;
  };
  window.fetch = withPageUser;
  return () => {
    if (window.fetch === withPageUser) window.fetch = original;
  };
}

/**
 * Keeps a tab from acting for someone it wasn't made for (#611). Every tab of a browser shares the session
 * cookie, so logging out or in in one changes who the others act for. A page that opens says who it was made
 * for on a channel every tab of this site hears, and a tab made for someone else shows the banner, keeping
 * what was typed in it. Its requests to the API say who it was made for, so the server refuses them meanwhile
 * (requireApiUser in src/lib/auth.ts).
 */
export function SessionWatch({ user }: { user: PageUser }) {
  // As the page opened: drawn again for someone else (a refresh after the cookie changed), it still acts for them.
  // A page drawn signed out acts for no one, so it's made for the first user it's drawn again for, as the start
  // page is once its guest workspace starts and Home takes its place (#628).
  const [page, setPage] = useState(user);
  if (!page && user) setPage(user);
  const pageId = page?.id ?? null;

  // A layout effect, so it's in place before the page's own effects load their data.
  useLayoutEffect(() => {
    if (!pageId) return;
    setPageUserId(pageId);
    const undo = sendPageUserWithFetch();
    return () => {
      undo();
      setPageUserId(null);
    };
  }, [pageId]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(SESSION_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const announced = readAnnouncement(event.data);
      if (announced) setNotice(sessionNotice(page, announced.user));
    };
    channel.postMessage({ user: page } satisfies SessionAnnouncement);
    return () => channel.close();
  }, [page]);

  // The server drew the page again for someone else before another tab said so.
  const nowId = user?.id ?? null;
  const nowGuest = Boolean(user?.isGuest);
  useEffect(() => {
    if (nowId !== pageId) setNotice(sessionNotice(page, nowId ? { id: nowId, isGuest: nowGuest } : null));
  }, [nowId, nowGuest, page, pageId]);

  return null;
}

/**
 * The same page for whoever is signed in now, or the list for a page of something only the old user had,
 * as after logging in from a guest workspace (#543).
 */
function reloadForNow() {
  const next = pageAfterGuestLogin(window.location.pathname);
  if (next === window.location.pathname) window.location.reload();
  else window.location.assign(next);
}

/**
 * Above the page once the browser is signed in as someone else than the tab was made for (#611). It stays until
 * a reload, or until the browser is that user again. The live region stays mounted, so the change is announced.
 */
export function SessionChangedBanner() {
  const current = useSyncExternalStore(subscribeNotice, () => notice, () => null);
  return (
    <div role="alert" className="shrink-0">
      {current ? (
        <div className="flex items-center gap-3 border-b border-line bg-warning-soft px-4 py-2 text-sm text-warning sm:px-6">
          <UserRound aria-hidden="true" className="h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1">{SESSION_NOTICE_TEXT[current]}</p>
          <button type="button" onClick={reloadForNow} className={cn(uiButtonClass, "shrink-0 px-3 py-1 font-semibold")}>
            Reload
          </button>
        </div>
      ) : null}
    </div>
  );
}
