import assert from "node:assert/strict";
import test from "node:test";
import { withLaterChanges } from "./page-tasks";

const at = (minute: number) => `2026-12-22T15:${String(minute).padStart(2, "0")}:00.000Z`;
const task = (id: string, status: string, minute: number) => ({ id, status, updatedAt: at(minute) });

test("a page that comes again shows what changed elsewhere, and drops what's gone", () => {
  const shown = [task("a", "IN_PROGRESS", 1), task("b", "TODO", 2), task("gone", "TODO", 3)];
  const fresh = [task("a", "DONE", 8), task("b", "TODO", 2), task("new", "TODO", 7)];
  assert.deepEqual(withLaterChanges(fresh, shown, at(10)), fresh);
});

test("what was changed or added here after the page was read stays", () => {
  const shown = [task("added", "TODO", 12), task("a", "DONE", 11), task("b", "TODO", 2)];
  const fresh = [task("a", "TODO", 1), task("b", "IN_PROGRESS", 9)];
  assert.deepEqual(withLaterChanges(fresh, shown, at(10)), [task("added", "TODO", 12), task("a", "DONE", 11), task("b", "IN_PROGRESS", 9)]);
});

test("the server's dates and the browser's text compare alike", () => {
  const shown = [{ id: "a", status: "DONE", updatedAt: at(11) as Date | string }];
  const fresh = [{ id: "a", status: "TODO", updatedAt: new Date(at(1)) as Date | string }];
  assert.equal(withLaterChanges(fresh, shown, at(10))[0].status, "DONE");
  assert.equal(withLaterChanges(fresh, shown, at(12))[0].status, "TODO");
});
