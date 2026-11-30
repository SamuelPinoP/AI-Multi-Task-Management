import assert from "node:assert/strict";
import test from "node:test";
import { actsForAnotherUser, isOwnApiRequest, readAnnouncement, sessionNotice, SESSION_NOTICE_TEXT } from "./session-watch-core";

const account = { id: "account-1", isGuest: false };
const otherAccount = { id: "account-2", isGuest: false };
const guest = { id: "guest-1", isGuest: true };
const otherGuest = { id: "guest-2", isGuest: true };

test("a tab made for an account says so when another tab logs out or switches accounts (#611)", () => {
  // Logging out lands in a new guest workspace (#608), and with guests off, signed out.
  assert.equal(sessionNotice(account, guest), "logged-out");
  assert.equal(sessionNotice(account, null), "logged-out");
  assert.equal(sessionNotice(account, otherAccount), "switched-accounts");
  assert.equal(SESSION_NOTICE_TEXT["logged-out"], "You logged out in another tab.");
});

test("a guest workspace's tab says so when another tab logs in or leaves it", () => {
  assert.equal(sessionNotice(guest, account), "logged-in");
  assert.equal(sessionNotice(guest, null), "left-guest");
  assert.equal(sessionNotice(guest, otherGuest), "left-guest");
});

test("nothing to say while the browser is still the page's user, or for a page drawn signed out", () => {
  // Logged out and back in to the same account, or signed up from the guest workspace, which keeps its user.
  assert.equal(sessionNotice(account, { ...account }), null);
  assert.equal(sessionNotice(guest, { id: guest.id, isGuest: false }), null);
  // The log-in page and the like have no workspace to save into.
  assert.equal(sessionNotice(null, account), null);
  assert.equal(sessionNotice(null, null), null);
});

test("only announcements this version understands count", () => {
  assert.deepEqual(readAnnouncement({ user: account }), { user: account });
  assert.deepEqual(readAnnouncement({ user: null }), { user: null });
  for (const data of [null, undefined, "account-1", {}, { user: "account-1" }, { user: { id: "" , isGuest: false } }, { user: { id: "a" } }, { user: { id: 1, isGuest: true } }]) {
    assert.equal(readAnnouncement(data), null, JSON.stringify(data));
  }
});

test("a page sends its user to this site's API only", () => {
  const page = "https://app.example/tasks?view=list";
  assert.equal(isOwnApiRequest("/api/tasks", page), true);
  assert.equal(isOwnApiRequest("https://app.example/api/tasks/1", page), true);
  // Pages, files and other sites never get it.
  assert.equal(isOwnApiRequest("/tasks", page), false);
  assert.equal(isOwnApiRequest("/apiary", page), false);
  assert.equal(isOwnApiRequest("/_next/static/chunk.js", page), false);
  assert.equal(isOwnApiRequest("https://other.example/api/tasks", page), false);
  assert.equal(isOwnApiRequest("http://app.example/api/tasks", page), false);
  assert.equal(isOwnApiRequest("http://[bad", page), false);
});

test("the server refuses a request only from a page made for someone else", () => {
  assert.equal(actsForAnotherUser("account-1", "guest-1"), true);
  assert.equal(actsForAnotherUser("account-1", "account-1"), false);
  // AI apps, scripts and pages from before don't say, and act for the session as before.
  assert.equal(actsForAnotherUser(null, "guest-1"), false);
  assert.equal(actsForAnotherUser(undefined, "guest-1"), false);
  assert.equal(actsForAnotherUser("", "guest-1"), false);
});
