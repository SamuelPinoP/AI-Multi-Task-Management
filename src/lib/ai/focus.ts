/**
 * The AI's message box keeps the keyboard (#609, Samuel, November 29): after logging in, on every page,
 * and after any click that isn't on something to type in, so a task can be typed at any moment.
 * Esc gives the keyboard up until the next click or page, so the single-key shortcuts work; Tab
 * gives it up until Tab again or five seconds without a key. In the open chat, Esc still closes it
 * (#308) and Tab moves through its buttons, the box leaving the keyboard alone until the next click.
 * Text in the AI's answers can still be highlighted to copy it, and the next key typed goes back
 * into the box.
 *
 * This file decides; `src/components/ai/ai-focus.tsx` watches the browser and does it. It holds
 * no DOM code, so the unit tests run every rule.
 */

/** How long the box waits after Tab, with no key pressed, before it takes the keyboard back. */
export const TAB_AWAY_MS = 5_000;

/**
 * The box's hold on the keyboard:
 * - "held": it takes the keyboard back whenever nothing else needs it (the usual state);
 * - "away": Esc in the box gave it up (or Tab, in the open chat), until the next click or page;
 * - "tab": Tab in the box gave it up for a moment, until Tab again or `TAB_AWAY_MS` without a key.
 */
export type FocusHold = "held" | "away" | "tab";

/**
 * Where the keyboard is:
 * - "box": the AI's message box;
 * - "nothing": the page itself (`document.body`);
 * - "field": something to type in, or a select;
 * - "layer": inside a menu, a picker, a dialog or the toasts, which handle their own keyboard;
 * - "control": a button, a link or anything else that isn't for typing.
 */
export type FocusSpot = "box" | "nothing" | "field" | "layer" | "control";

/** What made the browser half look again (see `shouldTakeFocus`). */
export type SettleCause =
  /** Another page opened. */
  | "page"
  /** The box appeared: the page loaded, or the chat opened or came back from its history. */
  | "box"
  /** A click ended. */
  | "click"
  /** The keyboard moved to a control. */
  | "focus"
  /** The keyboard left something, for nothing. */
  | "blur"
  /** A dialog, sheet, menu or picker went away. */
  | "layer"
  /** A key was let go. */
  | "key"
  /** The five seconds after Tab ran out. */
  | "timer";

export type SettleState = {
  hold: FocusHold;
  spot: FocusSpot;
  cause: SettleCause;
  /** A dialog or sheet is open: it has the keyboard, and the box waits behind it. */
  modal: boolean;
  /** The keyboard was last in a pop-over that's still open: the button there that had it was switched off, or went away. */
  popoverOpen: boolean;
  /** A mouse button is down: wait for the click to end. */
  pressing: boolean;
  /** Text outside a field is highlighted (part of an answer, to copy it). */
  selecting: boolean;
  /** Tab moved the keyboard to where it is, so the person is finding their way with it. */
  tabbedThere: boolean;
};

/**
 * Whether the box takes the keyboard back now. It never takes it from something to type in, from
 * a dialog, menu or picker, or while Tab has given it up for a moment. Nor does it while a pop-over
 * the keyboard was in is still open, which would close it: Mark done in a Calendar day is switched
 * off while its task is saved, and so loses the keyboard (#828). From the page itself it takes it
 * back unless text is highlighted to copy, or Esc gave it up (until a dialog that was open over it
 * closes, since the keyboard then has nowhere else to go). From a control it takes it back unless
 * Esc gave it up or Tab moved it there: a button the person clicked, a menu's button after a
 * choice, a pencil after its editor closes.
 */
export function shouldTakeFocus(state: SettleState): boolean {
  if (state.modal || state.popoverOpen || state.pressing) return false;
  if (state.spot === "box" || state.spot === "field" || state.spot === "layer") return false;
  if (state.hold === "tab" || state.selecting) return false;
  if (state.spot === "nothing") return state.hold === "held" || state.cause === "layer";
  return state.hold === "held" && !state.tabbedThere;
}

/**
 * What a mouse button was pressed on:
 * - "box": the AI's message box;
 * - "field": something to type in;
 * - "native": something whose press the browser must handle itself (a select, a slider, a color
 *   or file input, a video's controls, a scrollbar);
 * - "answer": text in the AI's conversation, which can be highlighted to copy it;
 * - "layer": inside a menu, a picker or a dialog;
 * - "other": anything else: the page, its text, a button, a link, a checkbox, a toast.
 */
export type PressTarget = "box" | "field" | "native" | "answer" | "layer" | "other";

/**
 * What to do when a mouse button goes down:
 * - "keep": cancel the press's default, so the box keeps the keyboard (no blur, no highlighting);
 * - "take": the same, and give the box the keyboard, which nothing had;
 * - "none": let the browser do as usual.
 */
export type PressAction = "keep" | "take" | "none";

export function pressAction({ button, modal, target, spot }: { button: number; modal: boolean; target: PressTarget; spot: FocusSpot }): PressAction {
  // The main and the right button; the middle one scrolls.
  if (button !== 0 && button !== 2) return "none";
  if (modal || target !== "other") return "none";
  if (spot === "box") return "keep";
  if (spot === "nothing") return "take";
  // Something else has the keyboard (a field, say, with its Save button pressed): the click goes on
  // as usual, and the box looks again once it ends.
  return "none";
}

export type KeyPress = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "isComposing">;

/**
 * What a key press does:
 * - "away": Esc in the box gives the keyboard up, until the next click or page;
 * - "tab-away": Tab in the box gives it up for a moment;
 * - "browse": Tab in the open chat's box moves on through the chat as usual, and the box leaves the
 *   keyboard alone until the next click, as after Esc;
 * - "back": Tab while it's given up for a moment takes it back;
 * - "type": a character typed while nothing for typing has the keyboard (after highlighting part of
 *   an answer, say) goes into the box;
 * - "wait": another key while it's given up for a moment starts the five seconds again;
 * - "end": a key in a dialog or picker that opened meanwhile, which then keeps the keyboard;
 * - "none": nothing.
 */
export type KeyAction = "away" | "tab-away" | "browse" | "back" | "type" | "wait" | "end" | "none";

/**
 * Whether a key press types into a text box: a character (Option's on a Mac and AltGr's on Windows,
 * which comes with Ctrl, included), or a paste. Other Ctrl and Cmd presses, such as copying, don't.
 */
export function typesText(press: KeyPress) {
  if (press.isComposing) return false;
  if ((press.ctrlKey || press.metaKey) && !press.altKey) return !press.shiftKey && press.key.toLowerCase() === "v";
  return press.key.length === 1;
}

function isTab(press: KeyPress) {
  return press.key === "Tab" && !press.ctrlKey && !press.metaKey && !press.altKey;
}

function isEscape(press: KeyPress) {
  return press.key === "Escape" && !press.ctrlKey && !press.metaKey && !press.altKey && !press.shiftKey;
}

export type KeyState = {
  press: KeyPress;
  hold: FocusHold;
  spot: FocusSpot;
  modal: boolean;
  /** The box is the open chat's, where Esc closes the chat (#308) and Tab moves through its buttons. */
  inOpenChat: boolean;
  /** Tab moved the keyboard to where it is. */
  tabbedThere: boolean;
};

export function keyAction({ press, hold, spot, modal, inOpenChat, tabbedThere }: KeyState): KeyAction {
  if (press.isComposing) return "none";
  if (spot === "box") {
    if (isEscape(press)) return inOpenChat ? "none" : "away";
    // After Esc, Tab moves through the page as usual, the box included.
    if (!isTab(press) || hold === "away") return "none";
    // In the open chat it moves through the chat's buttons, so a keyboard reaches a proposal's Apply.
    return inOpenChat ? "browse" : "tab-away";
  }
  if (hold === "tab") {
    if (modal || spot === "layer" || spot === "field") return "end";
    if (isTab(press)) return "back";
    if (isEscape(press)) return "away";
    return "wait";
  }
  // The page, or a control the person didn't Tab to (the conversation, with part of an answer
  // highlighted), has the keyboard: what they type goes into the box.
  const typingSpot = spot === "nothing" || (spot === "control" && !tabbedThere);
  if (hold === "held" && typingSpot && !modal && typesText(press)) return "type";
  return "none";
}

/** The input types a person types into, as `HTMLInputElement.type` names them; every other one is a control. */
const TYPED_INPUTS = new Set(["text", "search", "email", "url", "tel", "password", "number", "date", "datetime-local", "month", "time", "week"]);

/** Whether an input of this type is typed into (a text box, a number, a date). */
export function inputTakesTyping(type: string) {
  return TYPED_INPUTS.has(type.toLowerCase());
}

/** Input types whose press the browser must handle itself: dragging a slider, a color or file picker. */
const NATIVE_INPUTS = new Set(["range", "color", "file"]);

export function inputNeedsItsPress(type: string) {
  return NATIVE_INPUTS.has(type.toLowerCase());
}
