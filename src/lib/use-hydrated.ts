"use client";

import { useSyncExternalStore } from "react";

const subscribeToNothing = () => () => {};

/**
 * False while React takes over the page the server sent (hydrates it), true from then on, and true at once for what only
 * the browser renders. A text box in the server's page takes typing only once it's true (#669): taking the page over
 * rewrites a textarea's text, which in Chrome puts the caret back at the start, so words typed as the page started went
 * in front of the old ones, and words typed before it were lost.
 */
export function useHydrated() {
  return useSyncExternalStore(subscribeToNothing, () => true, () => false);
}
