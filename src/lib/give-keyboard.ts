/**
 * Gives an element the keyboard, with its focus ring only for someone who came `byKeyboard`: when a script does it, browsers
 * show the ring to people who tapped or clicked too, as after a pop-up closed.
 */
export function giveKeyboardTo(element: HTMLElement | null | undefined, byKeyboard: boolean) {
  // TypeScript doesn't know `focusVisible` yet.
  element?.focus({ preventScroll: true, focusVisible: byKeyboard } as FocusOptions);
}
