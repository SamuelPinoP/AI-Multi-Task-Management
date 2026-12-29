import assert from "node:assert/strict";
import test from "node:test";
import { keyboardInset, visibleBox } from "./keyboard-inset";

// An 812 px tall phone screen with a 336 px keyboard (#667).
test("with no keyboard the whole screen is in sight, so a sheet stays at the bottom", () => {
  assert.equal(keyboardInset(812, { offsetTop: 0, height: 812 }), 0);
});

test("the keyboard leaves the top of the screen in sight, and a sheet rises by its height", () => {
  assert.equal(keyboardInset(812, { offsetTop: 0, height: 476 }), 336);
});

test("when the browser scrolls the page up to show the field, a sheet rises only by what's still covered", () => {
  assert.equal(keyboardInset(812, { offsetTop: 120, height: 476 }), 216);
  assert.equal(keyboardInset(812, { offsetTop: 336, height: 476 }), 0);
});

test("never below the bottom of the screen", () => {
  assert.equal(keyboardInset(812, { offsetTop: 400, height: 476 }), 0);
});

test("a page that fills the screen ends right on the keyboard, also when the browser scrolled it up", () => {
  assert.deepEqual(visibleBox({ offsetTop: 0, height: 812, scale: 1 }), { top: 0, height: 812 });
  assert.deepEqual(visibleBox({ offsetTop: 0, height: 476, scale: 1 }), { top: 0, height: 476 });
  assert.deepEqual(visibleBox({ offsetTop: 120, height: 476, scale: 1 }), { top: 120, height: 476 });
});

test("a page pinched to look closer keeps its size", () => {
  assert.deepEqual(visibleBox({ offsetTop: 300, height: 406, scale: 2 }), { top: 0, height: 812 });
  assert.deepEqual(visibleBox({ offsetTop: 0, height: 812, scale: 1.0001 }), { top: 0, height: 812 });
});
