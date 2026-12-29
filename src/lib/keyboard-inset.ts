/**
 * A phone's keyboard shrinks only the visual viewport, the part of the page in sight, and not the layout viewport that
 * fixed boxes are placed in, on iPhone and on Android's Chrome alike. So a sheet pinned to the bottom of the screen
 * goes under the keyboard (#667).
 */

/** The part of the page in sight, as `window.visualViewport` gives it. */
export type VisibleArea = { offsetTop: number; height: number; scale?: number };

/**
 * How far above the bottom of the layout viewport (`layoutHeight`, `window.innerHeight`) the part in sight ends: the
 * keyboard's height, less what the browser scrolled the page by to show the field being typed in.
 */
export function keyboardInset(layoutHeight: number, visible: VisibleArea) {
  return Math.max(0, layoutHeight - visible.offsetTop - visible.height);
}

/**
 * Where a page that fills the screen goes to fill just the part in sight, from its first line to the keyboard (#782): how
 * far down the layout viewport, and how tall. Pinched to look closer, the page keeps its size and the screen shows a part
 * of it.
 */
export function visibleBox({ offsetTop, height, scale = 1 }: VisibleArea) {
  return scale > 1.01 ? { top: 0, height: height * scale } : { top: offsetTop, height };
}

/** Calls `update` now, and as the part of the page in sight changes, for as long as the element it's for is there. */
function follow(viewport: VisualViewport, update: () => void) {
  update();
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  return () => {
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
  };
}

/**
 * A ref for a sheet pinned to the bottom of the screen. While the element is mounted it keeps `--keyboard-inset`
 * (`keyboardInset()`) and `--visible-height` (the height in sight) on it, so `bottom: var(--keyboard-inset, 0px)` sits
 * the sheet right on the keyboard and a `max-height` from `--visible-height` keeps all of it in sight.
 */
export function keepAboveKeyboard(element: HTMLElement | null) {
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (!element || !viewport) return;
  return follow(viewport, () => {
    element.style.setProperty("--keyboard-inset", `${keyboardInset(window.innerHeight, viewport)}px`);
    element.style.setProperty("--visible-height", `${viewport.height}px`);
  });
}

/**
 * A ref for a page that fills the screen, such as a note on a phone (#782): `--visible-top` and `--visible-height` on it
 * are where the part in sight is (`visibleBox()`), so with a keyboard up the page ends right on it. `--keyboard-inset` is
 * how much of the bottom the keyboard covers, the phone's own gesture bar included.
 */
export function fillVisibleArea(element: HTMLElement | null) {
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (!element || !viewport) return;
  return follow(viewport, () => {
    const { top, height } = visibleBox(viewport);
    element.style.setProperty("--visible-top", `${top}px`);
    element.style.setProperty("--visible-height", `${height}px`);
    element.style.setProperty("--keyboard-inset", `${keyboardInset(window.innerHeight, { offsetTop: top, height })}px`);
  });
}
