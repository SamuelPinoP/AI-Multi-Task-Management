import assert from "node:assert/strict";
import test from "node:test";
import { changesTabs, isTab, KEEP_MS, trackKeptPages } from "./kept-pages-core";

/** The tracker with a clock, and what a visit to a page does: a click, the request for it unless it opens from memory, and its arrival. */
function browse(first = "/") {
  let time = 1_000_000;
  const pages = trackKeptPages(() => time);
  pages.arrived(first);
  const land = (address: string) => {
    for (const tab of pages.arrived(address)) pages.madeReady(tab);
  };
  return {
    pages,
    wait: (ms: number) => (time += ms),
    visit(address: string, how: "push" | "traverse" = "push") {
      const opens = pages.opens(address, how);
      if (opens !== "from memory") pages.asked(address);
      if (opens === "out of date") pages.refreshed(address);
      land(address);
      return opens;
    },
  };
}

test("a tab opens from memory once it was open before, and other pages always come from the server", () => {
  const { visit } = browse();
  assert.equal(visit("/notes"), "from the server");
  assert.equal(visit("/chats"), "from the server");
  assert.equal(visit("/notes"), "from memory");
  assert.equal(visit("/"), "from memory");
  assert.equal(visit("/chats"), "from memory");

  // Opening one of these does something on the server: a chat is read, a project is the one to jump back into.
  for (const address of ["/chats?project=p1", "/projects/p1/chat", "/projects/p1", "/tasks/t1"]) {
    assert.equal(isTab(address), false, address);
    visit(address);
    visit("/chats");
    assert.equal(visit(address), "from the server", address);
  }
  assert.equal(isTab("/projects/p1/board"), true);
});

test("after a change here, a tab is brought up to date as it opens, and the page behind the change isn't kept", () => {
  const { pages, visit } = browse();
  visit("/tasks");
  visit("/notes");
  // A request that changes something, sent and answered.
  pages.changed();
  pages.changed();
  assert.equal(visit("/tasks"), "out of date");
  // The refresh made the router drop Notes, which showed the change only on screen.
  assert.equal(visit("/notes"), "from the server");
  assert.equal(visit("/tasks"), "from memory");
});

test("a page asked for while a change is under way may miss it", () => {
  const { pages, visit } = browse();
  pages.changed();
  visit("/tasks");
  pages.changed();
  assert.deepEqual(pages.arrived("/notes"), [], "neither Home nor Tasks is kept");
  assert.equal(pages.canLoadAhead("/tasks"), false, "the router would take up its own copy");
});

test("a tab opens from memory for five minutes after the server drew it, however often it's opened", () => {
  const { visit, wait } = browse();
  visit("/tasks");
  visit("/notes");
  wait(KEEP_MS - 1_000);
  assert.equal(visit("/tasks"), "from memory");
  visit("/notes");
  wait(1_000);
  // The router counts from the last time it opened, and would still show it.
  assert.equal(visit("/tasks"), "out of date");
});

test("a page that the router has let go of comes from the server, and can load ahead", () => {
  const { pages, visit, wait } = browse();
  visit("/tasks");
  visit("/notes");
  wait(KEEP_MS);
  assert.equal(pages.canLoadAhead("/tasks"), false, "the router may still have its copy");
  wait(60_000);
  assert.equal(pages.canLoadAhead("/tasks"), true);
  assert.equal(visit("/tasks"), "from the server");
});

test("only a tab that isn't here yet loads ahead", () => {
  const { pages, visit } = browse();
  assert.equal(pages.canLoadAhead("/notes"), true);
  pages.madeReady("/notes");
  assert.equal(pages.canLoadAhead("/notes"), false, "it's ready, or on its way");
  assert.equal(visit("/notes"), "from memory");
  assert.equal(pages.canLoadAhead("/notes"), false, "it's on screen");
  assert.equal(pages.canLoadAhead("/chats?project=p1"), false, "loading a chat would mark it as read");
});

test("a tab that's opening doesn't load ahead as well, and is kept ready once it's left (#833)", () => {
  const { pages, visit } = browse();
  // On a slow device, the app may hear only after the click that the pointer is on the link.
  assert.equal(pages.opens("/tasks", "push"), "from the server");
  assert.equal(pages.canLoadAhead("/tasks"), false, "it's about to be asked for");
  pages.asked("/tasks");
  assert.equal(pages.canLoadAhead("/tasks"), false, "it's on its way");
  assert.equal(pages.canLoadAhead("/notes"), true, "another tab isn't");
  pages.arrived("/tasks");
  visit("/projects");
  assert.equal(visit("/tasks"), "from memory");

  // There, the next click can also come before the app knows that the tab is on screen.
  pages.opens("/goals", "push");
  pages.asked("/goals");
  pages.opens("/planner", "push");
  pages.asked("/planner");
  assert.deepEqual(pages.arrived("/goals"), [], "the planner is on its way");
  assert.deepEqual(pages.arrived("/planner"), ["/goals"]);
});

test("opening the tab that's on screen asks for what's new", () => {
  const { pages, visit } = browse();
  pages.madeReady("/chats");
  visit("/chats");
  assert.equal(visit("/chats"), "out of date");
  // Its address with a chat in it is the same page.
  pages.madeReady("/chats");
  visit("/chats?project=p1");
  assert.equal(pages.opens("/chats", "push"), "out of date");
});

test("back and forward show what the router kept, however old, unless something changed", () => {
  const { pages, visit, wait } = browse();
  visit("/tasks/t1");
  visit("/tasks");
  wait(KEEP_MS * 3);
  assert.equal(visit("/tasks/t1", "traverse"), "from memory");
  pages.changed();
  assert.equal(visit("/tasks", "traverse"), "out of date");
});

test("back from what a page put in its own address opens nothing (#782)", () => {
  const { pages, visit } = browse();
  visit("/notes");
  // A note opens on a phone: the page adds it with history.pushState, which the router doesn't count as going anywhere.
  pages.changed();
  assert.equal(pages.opens("/notes", "traverse"), "from the server");
  assert.equal(pages.opens("/notes?openNote=n1", "traverse"), "from the server", "forward, to the note");
  assert.equal(pages.opens("/notes", "traverse"), "from the server");

  // Opened with a link, it's a page the server drew, and the one before it doesn't have what changed since.
  visit("/notes?openNote=n2");
  pages.changed();
  assert.equal(pages.opens("/notes", "traverse"), "out of date");
});

test("back to the first page of a visit, from what it put in its own address, opens nothing", () => {
  const pages = trackKeptPages(() => 0);
  pages.arrived("/notes");
  pages.changed();
  assert.equal(pages.opens("/notes", "traverse"), "from the server");
});

test("a refresh leaves only the page it drew, and what was asked for after it", () => {
  const { pages, visit, wait } = browse();
  visit("/tasks");
  visit("/notes");
  wait(1_000);
  pages.asked("/notes");
  wait(100);
  pages.madeReady("/goals");
  pages.asked("/goals");
  pages.refreshed("/notes");
  assert.equal(pages.opens("/goals", "push"), "from memory");
  assert.equal(pages.opens("/tasks", "push"), "from the server");
  assert.equal(pages.opens("/tasks", "traverse"), "from the server");
});

test("a tab that couldn't load is asked for again on the next visit", () => {
  const { pages, visit } = browse();
  pages.asked("/notes");
  pages.failed("/notes");
  assert.deepEqual(pages.arrived("/notes"), ["/"]);
  visit("/tasks");
  assert.equal(visit("/notes"), "from the server");
  // It loaded this time, so it's kept.
  visit("/tasks");
  assert.equal(visit("/notes"), "from memory");
  // One that opened from memory may show an error too, when that came as it was loaded ahead.
  pages.failed("/notes");
  visit("/tasks");
  assert.equal(visit("/notes"), "out of date");
});

test("opening a project changes what Home offers to jump back into, and nothing else", () => {
  const { visit } = browse();
  visit("/notes");
  visit("/projects/p1");
  assert.equal(visit("/notes"), "from memory");
  assert.equal(visit("/"), "out of date");
});

test("a request that saves something counts as a change, unless no tab shows it", () => {
  for (const [method, path] of [["POST", "/api/tasks"], ["patch", "/api/notes/n1"], ["DELETE", "/api/events/e1"], ["PUT", "/api/agent/dock"]]) {
    assert.equal(changesTabs(method, path), true, `${method} ${path}`);
  }
  for (const [method, path] of [["GET", "/api/tasks"], ["HEAD", "/api/tasks"], ["POST", "/api/attachments/device"], ["POST", "/api/recent-shortcuts"], ["POST", "/notes"]]) {
    assert.equal(changesTabs(method, path), false, `${method} ${path}`);
  }
});
