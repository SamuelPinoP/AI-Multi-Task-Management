import assert from "node:assert/strict";
import test from "node:test";
import { isFullHeightPage, isNavItemActive, isOpenChat } from "./app-nav";

test("Home is active only on /", () => {
  assert.equal(isNavItemActive("/", { href: "/" }), true);
  assert.equal(isNavItemActive("/tasks", { href: "/" }), false);
});

test("exact items ignore nested paths", () => {
  assert.equal(isNavItemActive("/events", { href: "/events", exact: true }), true);
  assert.equal(isNavItemActive("/events/calendar", { href: "/events", exact: true }), false);
  assert.equal(isNavItemActive("/events/calendar", { href: "/events/calendar" }), true);
});

test("prefix items match nested paths but not lookalikes", () => {
  assert.equal(isNavItemActive("/projects/abc/chat", { href: "/projects" }), true);
  assert.equal(isNavItemActive("/projectsx", { href: "/projects" }), false);
});

test("extra paths count as the item", () => {
  const boards = { href: "/board", match: ["/tasks/board", "/tree"] };
  assert.equal(isNavItemActive("/tasks/board", boards), true);
  assert.equal(isNavItemActive("/tree/page-1", boards), true);
  assert.equal(isNavItemActive("/tasks", boards), false);
});

test("only the chat views and the AI page are full-height pages", () => {
  assert.equal(isFullHeightPage("/chats"), true);
  assert.equal(isFullHeightPage("/projects/p1/chat"), true);
  assert.equal(isFullHeightPage("/ai"), true);
  assert.equal(isFullHeightPage("/projects/p1"), false);
  assert.equal(isFullHeightPage("/projects/p1/board"), false);
  assert.equal(isFullHeightPage("/projects/p1/chat/extra"), false);
  assert.equal(isFullHeightPage("/chatsx"), false);
  assert.equal(isFullHeightPage("/aim"), false);
  assert.equal(isFullHeightPage("/tasks"), false);
});

test("an open chat has a bar of its own, and the list of chats has the app's (#779)", () => {
  const at = (address: string) => {
    const { pathname, searchParams } = new URL(address, "https://example.test");
    return isOpenChat(pathname, searchParams);
  };
  assert.equal(at("/chats?project=p1"), true);
  assert.equal(at("/chats?person=u1"), true);
  assert.equal(at("/projects/p1/chat"), true);
  assert.equal(at("/chats"), false);
  assert.equal(at("/chats?project="), false);
  assert.equal(at("/chats?filter=unread"), false);
  assert.equal(at("/projects/p1"), false);
  // Other pages pick a project in their address too.
  assert.equal(at("/notes?project=p1"), false);
  assert.equal(at("/ai"), false);
});
