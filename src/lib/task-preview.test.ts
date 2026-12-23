import assert from "node:assert/strict";
import test from "node:test";
import { asListTask, PREVIEW_LENGTH, previewFromStart, previewOf, START_LENGTH } from "./task-preview";

const words = (count: number, word = "word") => Array.from({ length: count }, (_, index) => `${word}${index}`).join(" ");
/** What the database sends of a description: its start, and a character more when it goes on. */
const startOf = (description: string) => [...description].slice(0, START_LENGTH + 1).join("");

test("a short description shows whole, and one in sections its first text (#768)", () => {
  assert.equal(previewOf("Call *Bob*\nbefore Friday"), "Call *Bob*\nbefore Friday");
  assert.equal(previewOf("## Summary\n\nLet people **export** tasks.\n\n## Notes\n\nLater"), "Let people export tasks.");
  assert.equal(previewOf("x".repeat(PREVIEW_LENGTH)), "x".repeat(PREVIEW_LENGTH));
  for (const nothing of [null, undefined, "", "## Summary", "## Estimate\n\n2 h"]) assert.equal(previewOf(nothing), null, String(nothing));
});

test("a long one is cut at a word, with … at its end", () => {
  const text = words(80);
  const shown = previewOf(text) ?? "";
  assert.ok(shown.endsWith("…") && shown.length <= PREVIEW_LENGTH && shown.length > PREVIEW_LENGTH - 10, shown);
  assert.equal(text[shown.length - 1], " ");
  assert.ok(text.startsWith(shown.slice(0, -1)));
  assert.equal(previewOf(`## Summary\n\n${text}`), shown);
  // One long word is cut inside it, but never inside an emoji.
  assert.equal(previewOf("x".repeat(300)), `${"x".repeat(PREVIEW_LENGTH - 1)}…`);
  assert.equal(previewOf("🙂".repeat(150)), `${"🙂".repeat((PREVIEW_LENGTH - 2) / 2)}…`);
});

test("the start of a description shows the same as the whole", () => {
  const long = words(400);
  for (const description of [
    "Call *Bob*",
    long,
    `Line one.\r\n\r\n${long}`,
    "🙂 ".repeat(400),
    "日本語のテキスト".repeat(100),
    `## Summary\n\n${long}`,
    `Intro **first**: ${long}\n\n## Notes\n\nLater`,
    "## Empty\n\n## Cost\n\n- Down payment: 5,000",
    `## Summary\n\nShort.\n\n## Notes\n\n${long}`,
  ]) {
    assert.equal(previewFromStart(startOf(description), description.includes("## ")), previewOf(description), description.slice(0, 40));
  }
});

test("a start that's mostly Markdown marks shows whole items, and that there's more", () => {
  const items = Array.from({ length: 60 }, (_, index) => `- [ ] **S${index}**`).join("\n");
  // Wherever in an item it ends.
  for (let more = 0; more < 14; more += 1) {
    const description = `## Steps${"!".repeat(more)}\n\n${items}`;
    const shown = previewFromStart(startOf(description), true) ?? "";
    assert.match(shown, /^S0 S1 S2 .*S\d+…$/);
    assert.ok((previewOf(description) ?? "").startsWith(shown.slice(0, -1)), shown);
  }
});

test("a plain description whose sections come later than its start shows without its Markdown, as the whole does", () => {
  const description = `**Buy** milk.\n\n${words(100)}\n\n## Notes\n\nLater`;
  assert.equal(previewFromStart(startOf(description), true), previewOf(description));
  assert.ok(previewOf(description)?.startsWith("Buy milk. word0"));
});

test("a saved task gets its preview in place of its description", () => {
  assert.deepEqual(asListTask({ id: "1", title: "Milk", description: "## Summary\n\nTwo **litres**." }), { id: "1", title: "Milk", preview: "Two litres." });
  assert.deepEqual(asListTask({ id: "1", description: null }), { id: "1", preview: null });
});
