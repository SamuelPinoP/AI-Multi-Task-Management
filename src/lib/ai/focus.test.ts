import assert from "node:assert/strict";
import test from "node:test";
import {
  inputNeedsItsPress,
  inputTakesTyping,
  keyAction,
  pressAction,
  shouldTakeFocus,
  TAB_AWAY_MS,
  typesText,
  type KeyPress,
  type KeyState,
  type SettleState,
} from "./focus";

/** The box holds the keyboard, which has just gone to the page itself after a click. */
function settle(overrides: Partial<SettleState> = {}): SettleState {
  return { hold: "held", spot: "nothing", cause: "click", modal: false, popoverOpen: false, pressing: false, selecting: false, tabbedThere: false, ...overrides };
}

function press(key: string, overrides: Partial<KeyPress> = {}): KeyPress {
  return { key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...overrides };
}

/** What a key does in the box on a page, the box holding the keyboard. */
function key(state: Partial<KeyState> & Pick<KeyState, "press">) {
  return keyAction({ hold: "held", spot: "box", modal: false, inOpenChat: false, tabbedThere: false, ...state });
}

test("the box takes the keyboard back from the page and from a clicked control", () => {
  for (const cause of ["page", "box", "click", "focus", "blur", "layer", "key", "timer"] as const) {
    assert.equal(shouldTakeFocus(settle({ cause })), true, cause);
    assert.equal(shouldTakeFocus(settle({ cause, spot: "control" })), true, cause);
  }
});

test("it never takes the keyboard from a field, a menu or picker, a dialog, or itself", () => {
  for (const spot of ["box", "field", "layer"] as const) assert.equal(shouldTakeFocus(settle({ spot })), false, spot);
  assert.equal(shouldTakeFocus(settle({ modal: true })), false);
  assert.equal(shouldTakeFocus(settle({ modal: true, spot: "control" })), false);
});

test("a pop-over that's still open keeps the keyboard once its button that had it is off or gone", () => {
  for (const cause of ["click", "blur", "key", "layer"] as const) {
    assert.equal(shouldTakeFocus(settle({ popoverOpen: true, cause })), false, cause);
    assert.equal(shouldTakeFocus(settle({ popoverOpen: true, cause, hold: "away" })), false, `${cause}, after Esc`);
  }
});

test("it waits while a mouse button is down, for the click to end", () => {
  assert.equal(shouldTakeFocus(settle({ pressing: true })), false);
  assert.equal(shouldTakeFocus(settle({ pressing: true, spot: "control", cause: "focus" })), false);
});

test("highlighted text stays highlighted, to be copied", () => {
  assert.equal(shouldTakeFocus(settle({ selecting: true })), false);
  assert.equal(shouldTakeFocus(settle({ selecting: true, spot: "control" })), false);
});

test("after Tab gave it up, only the timer or Tab again brings it back", () => {
  for (const spot of ["nothing", "control"] as const) {
    for (const cause of ["page", "click", "focus", "blur", "layer", "key", "timer"] as const) {
      assert.equal(shouldTakeFocus(settle({ hold: "tab", spot, cause })), false, `${spot} ${cause}`);
    }
  }
  // The timer and a click set the hold back first.
  assert.equal(shouldTakeFocus(settle({ hold: "held", cause: "timer" })), true);
  assert.equal(TAB_AWAY_MS, 5_000);
});

test("after Esc gave it up, the keyboard stays where the person moves it", () => {
  for (const cause of ["box", "click", "focus", "blur", "key", "timer"] as const) {
    assert.equal(shouldTakeFocus(settle({ hold: "away", cause })), false, cause);
    assert.equal(shouldTakeFocus(settle({ hold: "away", spot: "control", cause })), false, cause);
  }
  // A dialog opened with a shortcut leaves the keyboard nowhere when it closes: the box takes it.
  assert.equal(shouldTakeFocus(settle({ hold: "away", cause: "layer" })), true);
  // One opened from a button gives it back to that button, where it stays.
  assert.equal(shouldTakeFocus(settle({ hold: "away", spot: "control", cause: "layer" })), false);
});

test("a control Tab moved to keeps the keyboard; one it was sent to by the page doesn't", () => {
  assert.equal(shouldTakeFocus(settle({ spot: "control", cause: "focus", tabbedThere: true })), false);
  assert.equal(shouldTakeFocus(settle({ spot: "control", cause: "key", tabbedThere: true })), false);
  // The pencil after its editor closes, a menu's button after a choice.
  assert.equal(shouldTakeFocus(settle({ spot: "control", cause: "focus", tabbedThere: false })), true);
});

test("a press on the page keeps the keyboard in the box, or gives it back", () => {
  assert.equal(pressAction({ button: 0, modal: false, target: "other", spot: "box" }), "keep");
  assert.equal(pressAction({ button: 2, modal: false, target: "other", spot: "box" }), "keep");
  assert.equal(pressAction({ button: 0, modal: false, target: "other", spot: "nothing" }), "take");
  // The middle button scrolls.
  assert.equal(pressAction({ button: 1, modal: false, target: "other", spot: "box" }), "none");
});

test("a press on something to type in, a picker, a slider or an answer's text works as usual", () => {
  for (const target of ["box", "field", "native", "answer", "layer"] as const) {
    assert.equal(pressAction({ button: 0, modal: false, target, spot: "box" }), "none", target);
    assert.equal(pressAction({ button: 0, modal: false, target, spot: "nothing" }), "none", target);
  }
});

test("a press while a dialog is open, or while a field has the keyboard, works as usual", () => {
  assert.equal(pressAction({ button: 0, modal: true, target: "other", spot: "box" }), "none");
  for (const spot of ["field", "control", "layer"] as const) {
    assert.equal(pressAction({ button: 0, modal: false, target: "other", spot }), "none", spot);
  }
});

test("Esc in the box gives the keyboard up, except in the open chat, which it closes", () => {
  assert.equal(key({ press: press("Escape") }), "away");
  assert.equal(key({ press: press("Escape"), hold: "away" }), "away");
  assert.equal(key({ press: press("Escape"), inOpenChat: true }), "none");
  assert.equal(key({ press: press("Escape", { shiftKey: true }) }), "none");
});

test("Tab in the box gives the keyboard up for a moment; in the open chat, until the next click", () => {
  assert.equal(key({ press: press("Tab") }), "tab-away");
  assert.equal(key({ press: press("Tab", { shiftKey: true }) }), "tab-away");
  assert.equal(key({ press: press("Tab", { ctrlKey: true }) }), "none");
  // After Esc, Tab moves through the page as usual, the box included.
  assert.equal(key({ press: press("Tab"), hold: "away" }), "none");
  // In the open chat it moves through the chat's buttons, as before, so a keyboard reaches Apply.
  assert.equal(key({ press: press("Tab"), inOpenChat: true }), "browse");
  assert.equal(key({ press: press("Tab", { shiftKey: true }), inOpenChat: true }), "browse");
  assert.equal(key({ press: press("Tab"), inOpenChat: true, hold: "away" }), "none");
  // Other keys in the box are typing.
  assert.equal(key({ press: press("n") }), "none");
});

test("while Tab has it given up: Tab brings it back, other keys wait, Esc makes it last", () => {
  for (const spot of ["nothing", "control"] as const) {
    assert.equal(key({ press: press("Tab"), hold: "tab", spot }), "back", spot);
    assert.equal(key({ press: press("Tab", { shiftKey: true }), hold: "tab", spot }), "back", spot);
    assert.equal(key({ press: press("n"), hold: "tab", spot }), "wait", spot);
    assert.equal(key({ press: press("Escape"), hold: "tab", spot }), "away", spot);
  }
  // A shortcut opened a dialog or a picker: it keeps the keyboard, and Tab works inside it.
  assert.equal(key({ press: press("Tab"), hold: "tab", spot: "nothing", modal: true }), "end");
  assert.equal(key({ press: press("Tab"), hold: "tab", spot: "layer" }), "end");
  assert.equal(key({ press: press("a"), hold: "tab", spot: "field" }), "end");
});

test("a character typed while nothing for typing has the keyboard goes into the box", () => {
  assert.equal(key({ press: press("a"), spot: "nothing" }), "type");
  assert.equal(key({ press: press("v", { ctrlKey: true }), spot: "nothing" }), "type");
  // The conversation, with part of an answer highlighted in it.
  assert.equal(key({ press: press("a"), spot: "control" }), "type");
  assert.equal(key({ press: press("c", { ctrlKey: true }), spot: "nothing" }), "none");
  assert.equal(key({ press: press("c", { ctrlKey: true }), spot: "control" }), "none");
  assert.equal(key({ press: press("Enter"), spot: "nothing" }), "none");
  // Not after Esc, where the keys are shortcuts, not under a dialog, and not in a field, a menu, or
  // on a control Tab moved to.
  assert.equal(key({ press: press("n"), hold: "away", spot: "nothing" }), "none");
  assert.equal(key({ press: press("a"), spot: "nothing", modal: true }), "none");
  for (const spot of ["field", "layer"] as const) assert.equal(key({ press: press("a"), spot }), "none", spot);
  assert.equal(key({ press: press(" "), spot: "control", tabbedThere: true }), "none");
  assert.equal(key({ press: press("a", { isComposing: true }), spot: "nothing" }), "none");
});

test("what counts as typing", () => {
  for (const key of ["a", "A", " ", "?", "/", "é"]) assert.equal(typesText(press(key)), true, key);
  assert.equal(typesText(press("A", { shiftKey: true })), true);
  assert.equal(typesText(press("@", { ctrlKey: true, altKey: true })), true, "AltGr");
  assert.equal(typesText(press("å", { altKey: true })), true, "Option on a Mac");
  assert.equal(typesText(press("v", { ctrlKey: true })), true, "paste");
  assert.equal(typesText(press("V", { metaKey: true })), true, "paste on a Mac");
  for (const key of ["Enter", "Tab", "Escape", "ArrowDown", "Backspace", "Shift", "F5"]) assert.equal(typesText(press(key)), false, key);
  assert.equal(typesText(press("c", { ctrlKey: true })), false, "copy");
  assert.equal(typesText(press("v", { ctrlKey: true, shiftKey: true })), false);
  assert.equal(typesText(press("a", { isComposing: true })), false);
});

test("which inputs are typed into, and which need their own press", () => {
  for (const type of ["text", "search", "email", "url", "tel", "password", "number", "date", "datetime-local", "month", "time", "week", "TEXT"]) {
    assert.equal(inputTakesTyping(type), true, type);
  }
  for (const type of ["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "hidden", "image"]) {
    assert.equal(inputTakesTyping(type), false, type);
  }
  for (const type of ["range", "color", "file"]) assert.equal(inputNeedsItsPress(type), true, type);
  for (const type of ["text", "checkbox", "button"]) assert.equal(inputNeedsItsPress(type), false, type);
});
