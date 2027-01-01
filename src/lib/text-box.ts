// A text box that's as tall as its text, inside a page that scrolls (#782): where the line being typed is, and typing for
// the person. Only for the browser.
import { flushSync } from "react-dom";
import { inputTakesTyping } from "@/lib/ai/focus";
import { isTouchScreen } from "@/lib/dictation";
import { keyboardInset, visibleBox } from "@/lib/keyboard-inset";

export type TextBox = HTMLTextAreaElement | HTMLInputElement;

export function isTextBox(element: Element | null): element is TextBox {
  return element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && inputTakesTyping(element.type));
}

/** What a copy of the text needs to break its lines where the text box does. */
const COPIED_STYLES = ["boxSizing", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "paddingBottom", "paddingLeft", "paddingRight", "paddingTop", "tabSize", "textTransform", "wordSpacing"] as const;

/** Where the line with the caret is, in pixels from the top of the text box. */
function caretLine(box: HTMLTextAreaElement) {
  const style = getComputedStyle(box);
  const height = parseFloat(style.lineHeight);
  const at = box.selectionDirection === "backward" ? box.selectionStart : box.selectionEnd;
  // Most typing is at the end, whose line is the last one.
  if (at >= box.value.length) {
    const bottom = box.offsetHeight - parseFloat(style.paddingBottom);
    return { top: bottom - height, bottom };
  }
  // A text box doesn't say where its caret is, so a copy of it does, up to the end of the word the caret is in.
  const copy = document.createElement("div");
  for (const name of COPIED_STYLES) copy.style[name] = style[name];
  Object.assign(copy.style, { position: "absolute", visibility: "hidden", width: `${box.offsetWidth}px`, whiteSpace: "pre-wrap", overflowWrap: "break-word" });
  copy.append(box.value.slice(0, at));
  const word = document.createElement("span");
  word.textContent = /^\S*/.exec(box.value.slice(at))?.[0] || "\u200b";
  copy.append(word);
  document.body.append(copy);
  const top = word.offsetTop;
  copy.remove();
  return { top, bottom: top + height };
}

/**
 * Changes what the page has in a text box while someone may be typing in it, without moving the caret: React puts a new text
 * there whole, which would send it to the end.
 */
export function keepCaret(change: () => void) {
  const box = document.activeElement;
  if (!(box instanceof HTMLTextAreaElement)) return change();
  const { selectionStart, selectionEnd, selectionDirection } = box;
  flushSync(change);
  box.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
}

/** Scrolls `scroller`, by as little as it takes, until the line being typed in `box` shows with `room` around it. */
export function showCaret(scroller: HTMLElement, box: HTMLTextAreaElement, room = 12) {
  const line = caretLine(box);
  const start = box.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const above = start + line.top - room;
  const below = start + line.bottom + room - scroller.clientHeight;
  if (below > 0) scroller.scrollTop += below;
  else if (above < 0) scroller.scrollTop += above;
}

/**
 * Keeps a phone's keyboard down while this event is handled, for a text box that has the focus or is about to get it. Chrome on
 * Android shows it when a tap ends, anywhere on the page, and when a script gives a box the focus, also once the person has put
 * it away. It doesn't for a box that wants none then.
 */
export function keepKeyboardDown(box: Element | null = document.activeElement) {
  const viewport = window.visualViewport;
  if (!isTextBox(box) || !viewport || !isTouchScreen()) return;
  const { top, height } = visibleBox(viewport);
  if (keyboardInset(window.innerHeight, { offsetTop: top, height }) >= 1) return;
  box.inputMode = "none";
  window.setTimeout(() => box.removeAttribute("inputmode"));
}

/** Types `text` where the caret is, over what's marked, as the keyboard would: the browser's own Undo takes it out again, and only it. */
export function typeInto(box: TextBox, text: string) {
  // On Android, focusing the box that has the focus already brings back a keyboard that was put away.
  if (document.activeElement !== box) box.focus({ preventScroll: true });
  const start = box.selectionStart ?? box.value.length;
  const end = box.selectionEnd ?? start;
  // Chrome and Safari count what's typed next as part of the typing before it, until the caret is put somewhere.
  box.setSelectionRange(start, end);
  // Deprecated, and still the only way to type for someone that keeps their Undo. A dialog on top may keep the keyboard, and then it can't.
  if (document.activeElement === box && document.execCommand("insertText", false, text)) return;
  box.setRangeText(text, start, end, "end");
  box.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

/** The same for a box that doesn't have the keyboard: it stays where it was, and a phone doesn't bring its own up. */
export function typeAside(box: TextBox, text: string) {
  const before = document.activeElement;
  box.inputMode = "none";
  typeInto(box, text);
  keepKeyboardDown(before);
  if (before instanceof HTMLElement && before !== document.body) before.focus({ preventScroll: true });
  else box.blur();
  box.removeAttribute("inputmode");
}
