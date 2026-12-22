import assert from "node:assert/strict";
import test from "node:test";
import { isStillNeeded, OWN_DEVICES_FIRST_MS, peopleWhoGet, reconcile, sendsIn, soonest, WAITING_CLEANUP_MS, WAITING_DAYS } from "./mailbox-core";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = new Date("2026-12-22T10:00:00Z");

test("a file goes to everyone in its note's or task's project, or to who made it when it's in none", () => {
  assert.deepEqual(peopleWhoGet({ userId: "ana", project: null }), ["ana"]);
  // Ana made it and has left the project since. An invitation nobody accepted has no user.
  const project = { userId: "olga", members: [{ userId: "ben" }, { userId: "olga" }, { userId: null }] };
  assert.deepEqual(peopleWhoGet({ userId: "ana", project }), ["olga", "ben"]);
});

test("it's needed while any of them is signed in somewhere without it", () => {
  const signIns = [
    { id: "ana-phone", userId: "ana" },
    { id: "ana-pc", userId: "ana" },
    { id: "ben-pc", userId: "ben" },
    { id: "stranger", userId: "eve" },
  ];
  assert.ok(isStillNeeded(["ana"], signIns, ["ana-phone"]), "her PC doesn't have it");
  assert.equal(isStillNeeded(["ana"], signIns, ["ana-phone", "ana-pc"]), false, "nobody else counts");
  assert.ok(isStillNeeded(["ana", "ben"], signIns, ["ana-phone", "ana-pc"]), "the other member's PC doesn't");
  assert.equal(isStillNeeded(["ana", "ben"], signIns, ["ana-phone", "ana-pc", "ben-pc", null]), false, "a device that logged out counts for nobody");
  assert.equal(isStillNeeded(["carl"], signIns, []), false, "nobody signed in needs nothing");
});

test("the devices of whoever asks send first, and other people's right away when none of theirs has it", () => {
  const holders = [
    { deviceId: "ana-pc", userId: "ana" },
    { deviceId: "ben-pc", userId: "ben" },
  ];
  const asked = { askedAt: NOW, askedById: "ana", holders };
  const ana = { id: "ana-pc", userId: "ana" };
  const ben = { id: "ben-pc", userId: "ben" };
  assert.equal(sendsIn(asked, ana, NOW), 0);
  assert.equal(sendsIn(asked, ben, NOW), OWN_DEVICES_FIRST_MS);
  assert.equal(sendsIn(asked, ben, new Date(NOW.getTime() + OWN_DEVICES_FIRST_MS - 1)), 1);
  assert.equal(sendsIn(asked, ben, new Date(NOW.getTime() + OWN_DEVICES_FIRST_MS)), 0, "Ana's PC was off, so Ben's sends it");
  assert.equal(sendsIn({ ...asked, holders: [holders[1]] }, ben, NOW), 0);
  assert.equal(sendsIn({ ...asked, askedById: null }, ben, NOW), 0, "a new file is asked for by nobody in particular");
});

test("the record of a device's files follows what it says it has", () => {
  const recorded = (attachmentId: string, removedAt: Date | null = null) => ({ attachmentId, removedAt });
  const visible = new Set(["a", "b", "c", "d"]);
  assert.deepEqual(
    reconcile({
      held: ["a", "b", "hidden", "d"],
      visible,
      recorded: [recorded("a"), recorded("c"), recorded("d", NOW), recorded("lost-access"), recorded("removed", NOW)],
    }),
    {
      drop: ["hidden"],
      // "b" just arrived; "d" had been removed from here and is back.
      gained: ["b", "d"],
      // "c" was cleared by the browser. The other two can't be seen any more.
      lost: ["c", "lost-access", "removed"],
    },
  );
  assert.deepEqual(reconcile({ held: [], visible, recorded: [recorded("a", NOW)] }), { drop: [], gained: [], lost: [] }, "one removed on purpose stays so");
});

test("no file waits for more than a week, whenever the daily cleanup runs", () => {
  assert.equal(WAITING_DAYS, 7);
  // Vercel runs it at any minute of its hour, so up to 25 hours pass between two runs. The file one run just leaves is
  // deleted by the next.
  assert.ok(WAITING_CLEANUP_MS + 25 * HOUR <= WAITING_DAYS * DAY);
  assert.ok(WAITING_CLEANUP_MS > (WAITING_DAYS - 2) * DAY, "and it still gets most of the week");
});

test("the soonest time to ask again is in whole seconds", () => {
  assert.equal(soonest([]), null);
  assert.equal(soonest([20_000, 1_001]), 2);
  assert.equal(soonest([3]), 1);
});
