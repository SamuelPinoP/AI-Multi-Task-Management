import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_NOW } from "./screenshots-core.mjs";

// The clock stops for this whole file, which `node --test` runs in a process of its own.
const RealDate = Date;
await import("./fixed-clock.mjs");

test("now is always the demo's now", async () => {
  assert.equal(Date.now(), RealDate.parse(DEMO_NOW));
  assert.equal(new Date().toISOString(), DEMO_NOW);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(new Date().toISOString(), DEMO_NOW, "the clock doesn't move while timers run");
  assert.equal(Date(), new RealDate(DEMO_NOW).toString());
});

test("dates built from a value are untouched", () => {
  assert.equal(new Date(0).toISOString(), "1970-01-01T00:00:00.000Z");
  assert.equal(new Date(2026, 0, 2).getDate(), 2);
  assert.equal(new Date("2026-03-04T05:06:07Z").getTime(), RealDate.UTC(2026, 2, 4, 5, 6, 7));
  assert.equal(Date.UTC(2026, 0, 1), RealDate.UTC(2026, 0, 1));
  assert.equal(Date.parse(DEMO_NOW), RealDate.parse(DEMO_NOW));
});

test("every date is still a Date, whichever clock made it", () => {
  assert.ok(new Date() instanceof Date);
  assert.ok(new RealDate() instanceof Date);
  assert.ok(new Date() instanceof RealDate);
  assert.equal(Object.prototype.toString.call(new Date()), "[object Date]");

  class Deadline extends Date {}
  const deadline = new Deadline();
  assert.ok(deadline instanceof Deadline);
  assert.equal(deadline.toISOString(), DEMO_NOW);
});
