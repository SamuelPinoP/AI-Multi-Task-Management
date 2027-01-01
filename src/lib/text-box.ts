// A text box that's as tall as its text, inside a page that scrolls (#782): where the line being typed is, and typing for
// the person. Only for the browser.
import { flushSync } from "react-dom";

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

/** Types `text` where the caret is, over what's marked, as the keyboard would: the browser's own Undo takes it out again. */
export function typeInto(box: HTMLTextAreaElement, text: string) {
  box.focus({ preventScroll: true });
  // Deprecated, and still the only way to type for someone that keeps their Undo.
  if (document.execCommand("insertText", false, text)) return;
  box.setRangeText(text, box.selectionStart, box.selectionEnd, "end");
  box.dispatchEvent(new InputEvent("input", { bubbles: true }));
}
