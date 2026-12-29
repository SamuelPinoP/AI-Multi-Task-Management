"use client";

import { useSyncExternalStore } from "react";
import { Toaster as SonnerToaster } from "sonner";
import { useTheme } from "@/components/theme-provider";

export { toast } from "sonner";

const subscribeNever = () => () => {};

// What toasts keep above (#597): elements given ref={keepToastsAbove}, while they show.
const keptBelow = new Set<HTMLElement>();
let sizes: ResizeObserver | null = null;
let frame = 0;

function measure() {
  frame = 0;
  let above = 0;
  for (const element of keptBelow) {
    const { top, height } = element.getBoundingClientRect();
    // Hidden, an element keeps nothing: the tabs have no height on a computer, and aren't visible under a note's page (#782).
    if (height > 0 && getComputedStyle(element).visibility !== "hidden") above = Math.max(above, window.innerHeight - top);
  }
  const root = document.documentElement;
  if (above > 0) {
    root.dataset.toastsAbove = "";
    root.style.setProperty("--toasts-above", `${Math.ceil(above)}px`);
  } else {
    delete root.dataset.toastsAbove;
    root.style.removeProperty("--toasts-above");
  }
}

/**
 * Measures the toasts' place again, on the next frame. For what moves one of those elements without
 * changing its size, which nothing here sees: the AI bar does it to the Tasks page's bulk bar (#814).
 */
export function remeasureToasts() {
  frame ||= window.requestAnimationFrame(measure);
}

/**
 * A ref for what sits at the bottom of the screen, so toasts appear above it rather than over it
 * (#597): a page's own message box, which a toast covered Send on, the phone tabs, and the Tasks
 * page's bulk bar (#814). While one shows, how far its top is from the window's bottom goes in
 * --toasts-above (the highest one's, with several), which globals.css adds to the toasts' offset. It
 * follows the element as it grows with a longer message, and the window as it's resized. The AI bar
 * and its ✦ keep their own rule there.
 */
export function keepToastsAbove(element: HTMLElement | null) {
  if (!element) return;
  keptBelow.add(element);
  if (!sizes) {
    sizes = new ResizeObserver(remeasureToasts);
    window.addEventListener("resize", remeasureToasts);
  }
  sizes.observe(element);
  return () => {
    keptBelow.delete(element);
    sizes?.unobserve(element);
    if (!keptBelow.size) {
      sizes?.disconnect();
      sizes = null;
      window.removeEventListener("resize", remeasureToasts);
    }
    remeasureToasts();
  };
}

export function Toaster() {
  const { resolvedTheme } = useTheme();
  // The server can't know the saved theme, so mount after hydration.
  const mounted = useSyncExternalStore(subscribeNever, () => true, () => false);

  if (!mounted) return null;

  return (
    <SonnerToaster
      theme={resolvedTheme}
      position="bottom-right"
      closeButton
      toastOptions={{
        classNames: {
          // Sonner's own toasts get the app's look; custom ones (toast.custom, such as the AI bar's
          // "Moved to AI page", #308) draw their own.
          toast:
            "data-[styled=true]:!rounded-xl data-[styled=true]:!border-line data-[styled=true]:!bg-raised data-[styled=true]:!text-ink data-[styled=true]:!shadow-raised",
          description: "!text-muted",
          actionButton: "!bg-accent !text-accent-ink",
        },
      }}
    />
  );
}
