// Which tabs open from what the router kept of them, and which have to come from the server first (#777). Plain functions
// with the clock passed in, for the unit tests; kept-pages.ts connects them to the router.

const TABS = new Set([
  "/",
  "/ai",
  "/board",
  "/chats",
  "/events",
  "/events/calendar",
  "/goals",
  "/integrations",
  "/notes",
  "/planner",
  "/projects",
  "/roadmap",
  "/tasks",
  "/today",
  "/trash",
  "/tree",
]);

/**
 * Whether this is one of the tabs people move between, which load ahead and open from memory. A page that does something when
 * it's opened isn't one: a chat is then read, and a project is the one Home offers to jump back into.
 */
export function isTab(address: string) {
  return TABS.has(address) || /^\/projects\/[^/?]+\/board$/.test(address);
}

/** How long a page opens from memory: as long as the router keeps one (Next's `staleTimes.static`), five minutes. */
export const KEEP_MS = 5 * 60_000;

/** The router counts its five minutes from when the page's data arrived, so its copy can outlast ours by that wait. */
const ROUTER_LAGS_MS = 30_000;

/** The changes a copy has seen once it's out of date for good: a number the count never has. */
const TOO_FEW = -1;

type Copy = {
  /** When the server was asked for the page, and how many changes there had been by then. */
  askedAt: number;
  changes: number;
  /** Whether the router opens the page from it without asking the server again, because it was told to have it ready. */
  ready: boolean;
  /** When the router last took it up, which starts its five minutes again. */
  usedAt: number;
};

/** What someone gets on the way to a page: the one the server has now, what the router kept of it, or a copy that's out of date. */
export type Opens = "from the server" | "from memory" | "out of date";

const pathOf = (address: string) => address.split("?")[0];

/** Requests that save something no tab shows, and go out by themselves: which attached files this browser has (#743), and which note was opened last. */
const SHOWN_NOWHERE = new Set(["/api/attachments/device", "/api/recent-shortcuts"]);

/** Whether what a request changed may show on a tab. After a server action, such as the Planner's, the router starts afresh by itself. */
export function changesTabs(method: string, path: string) {
  return !["GET", "HEAD"].includes(method.toUpperCase()) && path.startsWith("/api/") && !SHOWN_NOWHERE.has(path);
}

export function trackKeptPages(now: () => number = Date.now) {
  /** By address: the path, and the query if there's one. */
  const copies = new Map<string, Copy>();
  let changes = 0;
  let here = "";
  /** The address someone went to last: the page on screen, or the one that's opening. Before that, they're on the first one. */
  let goneTo = "";
  let firstPage = "";

  const isCurrent = (copy: Copy) => copy.changes === changes && now() - copy.askedAt < KEEP_MS;
  /** What the router has of the page, as far as we can tell. */
  const copyOf = (address: string) => {
    const copy = copies.get(address);
    return copy && now() - copy.usedAt < KEEP_MS + ROUTER_LAGS_MS ? copy : undefined;
  };
  /**
   * Whether the router can have the page at `address` ready before it's opened. Not when it would take up a copy that's out of
   * date instead. Not while the page is opening either, though a slow device may hear only then that the pointer is on its link
   * (#833): the router can already count it as the page on screen, and then has nothing ready for the next visit.
   */
  const canLoadAhead = (address: string) => {
    const copy = copyOf(address);
    return isTab(address) && address !== here && address !== goneTo && (!copy || (isCurrent(copy) && !copy.ready));
  };
  return {
    /** The server is asked for the page at `address`. */
    asked(address: string) {
      copies.set(address, { askedAt: now(), changes, ready: copyOf(address)?.ready ?? false, usedAt: now() });
      // The server notes which project was opened last, for Home's Jump back in.
      const home = copies.get("/");
      if (home && /^\/projects\/[^/]+$/.test(pathOf(address))) home.changes = TOO_FEW;
    },

    /** Something a tab may show is changing, or has changed: no copy made so far can be trusted. */
    changed() {
      changes += 1;
    },

    /** The server drew the page at `address` again, on a refresh. The router let go of the others when it asked for that. */
    refreshed(address: string) {
      const drawn = copies.get(address) ?? { askedAt: now(), changes, usedAt: now() };
      for (const [other, { askedAt }] of copies) if (askedAt <= drawn.askedAt) copies.delete(other);
      copies.set(address, { ...drawn, ready: false });
    },

    /** The page at `address` couldn't load, so what the router kept of it is its error. */
    failed(address: string) {
      const copy = copies.get(address) ?? { askedAt: now(), ready: false, usedAt: now() };
      copies.set(address, { ...copy, changes: TOO_FEW });
    },

    /** The page at `address` is on screen. Returns the tabs that the router can have ready to open again, from what it kept of them. */
    arrived(address: string) {
      here = pathOf(address);
      firstPage ||= address;
      if (!copies.has(address)) copies.set(address, { askedAt: now(), changes, ready: false, usedAt: now() });
      return [...copies.keys()].filter((tab) => copyOf(tab) && canLoadAhead(tab));
    },

    canLoadAhead,

    /** The router was told to have the page at `address` ready, from what it kept or else from the server. */
    madeReady(address: string) {
      const copy = copyOf(address);
      copies.set(address, { askedAt: copy?.askedAt ?? now(), changes: copy?.changes ?? changes, ready: true, usedAt: now() });
    },

    /** Someone goes to `address`: with a link or `router.push()`, or back or forward to it (`traverse`). */
    opens(address: string, how: "push" | "replace" | "traverse"): Opens {
      // Back and forward take what the router kept, however old it is.
      const back = how === "traverse";
      const copy = back ? copies.get(address) : copyOf(address);
      // Or they only add to the page on screen, or take away, what it put in its address itself with `history.pushState`: a note
      // opened on a phone (#782), say. The router never left the page, so there's nothing to open.
      if (back && pathOf(address) === here && (address === (goneTo || firstPage) || !copy)) return "from the server";
      goneTo = address;
      if (!copy || !(back || copy.ready)) return "from the server";
      // Opening the tab that's on screen already asks for what's new.
      if (back ? copy.changes !== changes : !isCurrent(copy) || pathOf(address) === here) return "out of date";
      copy.usedAt = now();
      return "from memory";
    },
  };
}
