"use client";

import { useSyncExternalStore } from "react";

/** Tailwind's `lg:`, where the sidebar shows. */
const WIDE_SCREEN_QUERY = "(min-width: 1024px)";

function subscribe(onChange: () => void) {
  const query = window.matchMedia(WIDE_SCREEN_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * True where the sidebar shows (Tailwind's `lg:`), for what CSS alone can't switch: the AI bar's
 * chat floats over the page there and opens full screen below it, and on the AI page a new task's
 * draft is a column beside the chat there and a sheet over the page below it (#551). The server
 * renders the computer's layout.
 */
export function useWideScreen() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE_SCREEN_QUERY).matches,
    () => true,
  );
}
