import { useSyncExternalStore } from "react";

/**
 * Who the page in this tab was made for, as SessionWatch sets it (src/components/session-watch.tsx): the user
 * its requests to the API name (#611), and whose kept text it reads and writes (#619). Null on a page made for
 * no one. It stays the same when the session ends, so what's typed then is kept for the right account.
 */
let pageUserId: string | null = null;

export function getPageUserId() {
  return pageUserId;
}

export function setPageUserId(id: string | null) {
  pageUserId = id;
}

const subscribeToNothing = () => () => {};

/** The same for a component to draw with: null while the server draws the page. */
export function usePageUserId() {
  return useSyncExternalStore(subscribeToNothing, getPageUserId, () => null);
}
