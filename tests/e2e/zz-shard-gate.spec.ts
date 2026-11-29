import { expect, test } from "@playwright/test";

// Temporary, not for merging: shows that a failing shard turns the required check red (#596).
test("fails on purpose, to show a failing shard fails the check", () => {
  expect(1).toBe(2);
});
