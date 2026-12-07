// The e2e helpers' unique names, tested here: Playwright would load a .test.ts file in tests/e2e as a spec.
import assert from "node:assert/strict";
import test from "node:test";
import { parseQuickAdd } from "../src/lib/quick-add-parse";
import { uniqueName } from "./e2e/helpers";

// The e2e tests type these names into quick add and then look for the task by the name, so quick add must leave
// every one as typed: it read "Draft slides 669d132d sat" as due in 132 days, not on Saturday (#692).
test("quick add reads no date in a unique name", () => {
  const now = new Date(2026, 11, 1, 12);
  const misread = Array.from({ length: 5000 }, () => uniqueName("Draft slides")).filter((name) => {
    const alone = parseQuickAdd(name, { now });
    return alone.title !== name || alone.dueDate !== null || parseQuickAdd(`${name} sat`, { now }).dueText !== "sat";
  });
  assert.deepEqual(misread, []);
});
