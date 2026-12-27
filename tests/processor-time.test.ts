import assert from "node:assert/strict";
import test from "node:test";
import { processorTime } from "./processor-time";

test("processor time counts work, and not the time a test waits for its turn (#840)", () => {
  const waiting = processorTime(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300));
  assert.ok(waiting < 100, `waiting took ${waiting} ms`);
  // Looks again from every "<" for a ">" that never comes: 200 million steps.
  const working = processorTime(() => /<[^>]*>/.test("<".repeat(20_000)));
  assert.ok(working > 10, `working took ${working} ms`);
});
