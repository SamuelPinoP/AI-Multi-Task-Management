import { useEffect, useRef } from "react";
import { createActivityTracker } from "@/lib/page-activity-core";

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

/** Decides, once per return, whether what the pages show needs refreshing: it calls `refreshPages` only then. */
export type ReturnGate = (refreshPages: () => void) => void;

let tracker: ReturnType<typeof createActivityTracker> | null = null;
const refreshListeners = new Set<() => void>();
let returnGate: ReturnGate | null = null;

function refreshPages() {
  for (const listener of refreshListeners) listener();
}

function startTracking() {
  if (tracker) return;
  const created = createActivityTracker();
  tracker = created;
  const cameBack = () => {
    if (returnGate) returnGate(refreshPages);
    else refreshPages();
  };
  // Offline, as just after waking a laptop, a refresh would only fail: "online" runs it instead.
  const notify = (returned: boolean) => {
    if (returned && navigator.onLine) cameBack();
  };
  for (const type of ACTIVITY_EVENTS) window.addEventListener(type, () => notify(created.activity()), { passive: true });
  window.addEventListener("focus", () => notify(created.returned()));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") notify(created.returned());
  });
  window.addEventListener("online", cameBack);
}

/** True after ten minutes without a click, key press, scroll or touch: automatic checks wait for the reader. */
export function isPageIdle() {
  return tracker?.isIdle() ?? false;
}

/**
 * Calls `refresh` when the reader comes back to the page (the tab shows again, the window gets focus, or they
 * click, type or scroll after half a minute away, say after accepting an invitation on their phone) and
 * something may have changed meanwhile. In the workspace the app shell first asks the server once whether
 * anything did (`gateReturnRefreshes()`), so coming back to an open tab costs one small request rather than
 * every page's refetch; elsewhere it runs on each return. Returns the unsubscribe.
 */
export function onReturnRefresh(refresh: () => void) {
  startTracking();
  refreshListeners.add(refresh);
  return () => {
    refreshListeners.delete(refresh);
  };
}

/**
 * `onReturnRefresh()` for a component: refreshes when the reader comes back, rather than on a timer, so other
 * devices' changes show up without keeping the free database awake.
 */
export function useRefreshOnReturn(refresh: () => void) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => onReturnRefresh(() => latest.current()), []);
}

/** Runs the pages' `useRefreshOnReturn` refreshes now: the app shell's, after a live hint (#496) when something changed. */
export function runPageRefreshes() {
  refreshPages();
}

/**
 * Puts the app shell between coming back and the pages' refreshes: `gate` runs on each return instead and calls
 * `refreshPages` only when something changed. Returns the removal.
 */
export function gateReturnRefreshes(gate: ReturnGate) {
  startTracking();
  returnGate = gate;
  return () => {
    if (returnGate === gate) returnGate = null;
  };
}
