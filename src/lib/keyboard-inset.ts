/**
 * A phone's keyboard shrinks only the visual viewport, the part of the page in sight, and not the layout viewport that
 * fixed boxes are placed in, on iPhone and on Android's Chrome alike. So a sheet pinned to the bottom of the screen
 * goes under the keyboard (#667).
 */

/** The part of the page in sight, as `window.visualViewport` gives it. */
export type VisibleArea = { offsetTop: number; height: number };

/**
 * How far above the bottom of the layout viewport (`layoutHeight`, `window.innerHeight`) the part in sight ends: the
 * keyboard's height, less what the browser scrolled the page by to show the field being typed in.
 */
export function keyboardInset(layoutHeight: number, visible: VisibleArea) {
  return Math.max(0, layoutHeight - visible.offsetTop - visible.height);
}

/**
 * A ref for a sheet pinned to the bottom of the screen. While the element is mounted it keeps `--keyboard-inset`
 * (`keyboardInset()`) and `--visible-height` (the height in sight) on it, so `bottom: var(--keyboard-inset, 0px)` sits
 * the sheet right on the keyboard and a `max-height` from `--visible-height` keeps all of it in sight.
 */
export function keepAboveKeyboard(element: HTMLElement | null) {
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (!element || !viewport) return;
  const update = () => {
    element.style.setProperty("--keyboard-inset", `${keyboardInset(window.innerHeight, viewport)}px`);
    element.style.setProperty("--visible-height", `${viewport.height}px`);
  };
  update();
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  return () => {
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
  };
}
