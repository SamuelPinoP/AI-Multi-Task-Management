import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useOptimistic } from "react";
import { changesTabs, trackKeptPages } from "@/lib/kept-pages-core";

/*
 * Tabs that open at once (#777). The router keeps every page it showed for five minutes, and still asks the server for it on
 * each visit. Told to have a page ready, with `router.prefetch(address, { kind: "full" })`, it takes the one it kept, without a
 * request, and the next click opens it in the same frame.
 *
 * It then opens that copy whatever changed meanwhile. So this watches for changes, and a page that may be out of date is
 * refreshed as it's opened: the page before it stays on screen until the new one is there. What counts as out of date is in
 * kept-pages-core.ts. A change made on another device shows up right after, when the app shell asks the server whether
 * anything changed, as it does on each switch.
 */

type Router = Pick<ReturnType<typeof useRouter>, "prefetch" | "refresh">;

const pages = trackKeptPages();
let router: Router | null = null;
let showSelected: ((path: string) => void) | null = null;
/** Whether the page on screen, or the one that's opening, came from memory. */
let fromMemory = false;
/** The path of the page on screen, and how far down each page was when it was left. */
let onScreen = "";
const leftAt = new Map<string, number>();
/** The path that Back or Forward is opening, if one of them is. */
let backTo: string | null = null;

const mainColumn = () => document.getElementById("main-content");

/** A page's address as the tracker knows it: its path and query, without what the router adds to its requests. */
function addressOf(url: string) {
  const { pathname, searchParams } = new URL(url, window.location.href);
  searchParams.delete("_rsc");
  const query = searchParams.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function getReady(address: string) {
  // Like a <Link>, nothing loads ahead in development, where that would compile the page.
  if (!router || process.env.NODE_ENV !== "production") return;
  router.prefetch(address, { kind: "full" });
  pages.madeReady(address);
}

/** Someone is about to open the page behind a link. A tab is loaded meanwhile. */
export function loadAhead(href: string) {
  const address = addressOf(href);
  if (pages.canLoadAhead(address)) getReady(address);
}

/** Every link, `router.push()` and Back tells this before it opens a page (src/instrumentation-client.ts), inside its transition. */
export function goingTo(url: string, how: "push" | "replace" | "traverse") {
  const address = addressOf(url);
  const opens = pages.opens(address, how);
  fromMemory = opens === "from memory";
  leftAt.set(onScreen, mainColumn()?.scrollTop ?? 0);
  backTo = how === "traverse" ? address.split("?")[0] : null;
  // Queued, so the refresh is one of the page that's opening, not of the one before it.
  if (opens === "out of date") queueMicrotask(() => router?.refresh());
  if (!address.includes("?")) showSelected?.(address);
}

/**
 * Takes note of a request this page makes to the site: for a page, or one that changes something. Returns what to call once
 * a change is through, since a page asked for in between may miss it.
 */
export function noticeRequest(input: RequestInfo | URL, init?: { method?: string; headers?: HeadersInit }) {
  const request = input instanceof Request ? input : null;
  const url = new URL(request?.url ?? String(input), window.location.href);
  if (url.origin !== window.location.origin) return undefined;
  const headers = new Headers(init?.headers ?? request?.headers);
  if (headers.has("rsc")) {
    // A prefetch with this header brings only the page's outline.
    if (!headers.has("next-router-prefetch")) pages.asked(addressOf(url.href));
    return undefined;
  }
  if (!changesTabs(init?.method ?? request?.method ?? "GET", url.pathname)) return undefined;
  pages.changed();
  return pages.changed;
}

/** Something a tab may show changed without a request that says so: elsewhere, as the server just told, or in a cookie it's drawn with. */
export const tabsChanged = pages.changed;

/** The server, asked after the page on screen opened, says that something changed. If that page came from memory, it's drawn again. */
export function refreshIfFromMemory() {
  if (fromMemory) router?.refresh();
}

function arrived() {
  const address = addressOf(window.location.href);
  const keptTabs = pages.arrived(address);
  // The router leaves a page blank for good when its data was on its way as it was opened, and then failed.
  const blank = fromMemory && mainColumn()?.childElementCount === 0;
  if (blank) router?.refresh();
  else keptTabs.forEach(getReady);
}

/** An error page's part: the next visit asks the server again, rather than opening the same error from memory. */
export function useNotKept(error: unknown) {
  useEffect(() => pages.failed(addressOf(window.location.href)), [error]);
}

/**
 * The app shell's part. `drawn` is what the server brought for the shell itself, which is new after a refresh. Returns the
 * path of the tab to show as selected: a clicked one at once, though its page may still be on its way.
 */
export function useKeptPages(drawn: unknown) {
  const appRouter = useRouter();
  const pathname = usePathname();
  const [selected, setSelected] = useOptimistic<string | null>(null);

  useEffect(() => {
    router = appRouter;
    showSelected = setSelected;
    return () => {
      router = null;
      showSelected = null;
    };
  }, [appRouter, setSelected]);

  // In this order: after a refresh the router has no other page left to have ready.
  useEffect(() => pages.refreshed(addressOf(window.location.href)), [drawn]);
  useEffect(arrived, [pathname]);
  // The browser scrolls back to where a page was left only when the page scrolls as a whole, and here its main column does.
  useLayoutEffect(() => {
    onScreen = pathname;
    if (pathname === backTo) mainColumn()?.scrollTo({ top: leftAt.get(pathname) ?? 0, behavior: "instant" });
  }, [pathname]);

  return selected ?? pathname;
}
