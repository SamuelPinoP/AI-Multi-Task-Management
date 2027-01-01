import { useEffect } from "react";
import { isTouchScreen } from "@/lib/dictation";

/** Keeps a phone's screen on. Once it goes off, many stop the microphone, and some a download too. */
export function useScreenStaysOn(on: boolean) {
  useEffect(() => {
    if (!on || !isTouchScreen() || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let isOver = false;
    const ask = async () => {
      if (document.hidden) return;
      try {
        const got = await navigator.wakeLock.request("screen");
        if (isOver) void got.release();
        else lock = got;
      } catch {
        // Not with a low battery.
      }
    };
    void ask();
    // The browser lets go of it whenever the page is hidden.
    document.addEventListener("visibilitychange", ask);
    return () => {
      isOver = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release();
    };
  }, [on]);
}
