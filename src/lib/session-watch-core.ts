// Kept free of server-only imports: the browser and API routes share these, and they can be unit tested with plain Node.

/** Who a page was made for: the session's user when the server drew it, or null for a page drawn signed out. */
export type PageUser = { id: string; isGuest: boolean } | null;

/** The channel every tab of this site hears: a page that opens says who it was made for there (#611). */
export const SESSION_CHANNEL = "ai-multi-session";

export type SessionAnnouncement = { user: PageUser };

/** What a tab says once the browser is signed in as someone else than the one it was made for. */
export type SessionNotice = "logged-out" | "logged-in" | "switched-accounts" | "left-guest";

export const SESSION_NOTICE_TEXT: Record<SessionNotice, string> = {
  "logged-out": "You logged out in another tab.",
  "logged-in": "You logged in from another tab.",
  "switched-accounts": "You switched accounts in another tab.",
  "left-guest": "You left this guest workspace in another tab.",
};

/**
 * What a page made for `page` says now that the browser is signed in as `now`: nothing while it's still the
 * same user, as after logging out and back in to the same account, or on a page drawn signed out, which has
 * no workspace to save into. Logging out lands in a new guest workspace (#608), so for an account that's
 * logging out too.
 */
export function sessionNotice(page: PageUser, now: PageUser): SessionNotice | null {
  if (!page || page.id === now?.id) return null;
  const nowAccount = Boolean(now && !now.isGuest);
  if (page.isGuest) return nowAccount ? "logged-in" : "left-guest";
  return nowAccount ? "switched-accounts" : "logged-out";
}

/** The page another tab announced, or null for a message this version can't read. */
export function readAnnouncement(data: unknown): SessionAnnouncement | null {
  if (!data || typeof data !== "object" || !("user" in data)) return null;
  const { user } = data as { user: unknown };
  if (user === null) return { user: null };
  if (!user || typeof user !== "object") return null;
  const { id, isGuest } = user as { id?: unknown; isGuest?: unknown };
  return typeof id === "string" && id && typeof isGuest === "boolean" ? { user: { id, isGuest } } : null;
}

/** Whether a request goes to this site's API, so it carries the page's user. `pageUrl` resolves relative addresses. */
export function isOwnApiRequest(url: string, pageUrl: string) {
  try {
    const target = new URL(url, pageUrl);
    return target.origin === new URL(pageUrl).origin && target.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

/**
 * Whether a request from a page made for `pageUserId` would act for another user than the session's: the
 * browser logged out or in in another tab since the page opened. Requests that don't say (AI apps, scripts,
 * pages from before #611) act for the session, as before.
 */
export function actsForAnotherUser(pageUserId: string | null | undefined, sessionUserId: string) {
  return Boolean(pageUserId) && pageUserId !== sessionUserId;
}
