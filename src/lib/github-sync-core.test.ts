import assert from "node:assert/strict";
import test from "node:test";
import {
  changedByGithubSync,
  describeGithubSync,
  describeGithubWait,
  githubIssueVia,
  githubSyncFloor,
  githubSyncScopeOf,
  githubVia,
  isGithubVia,
  planGithubSync,
  readGithubRecord,
  githubSyncUnderWay,
  secondsUntilGithubSync,
  type GithubLink,
  type GithubRecord,
  type GithubSyncRules,
  type LinkableTask,
} from "./github-sync-core";

const REPO = "acme/plans";
const at = (time: string) => new Date(`2026-12-22T${time}:00Z`);

test("a project asks GitHub every 2 minutes at most", () => {
  const started = at("12:00");
  assert.equal(secondsUntilGithubSync(null, started), 0);
  assert.equal(secondsUntilGithubSync(started, started), 120);
  assert.equal(secondsUntilGithubSync(started, new Date(started.getTime() + 60_500)), 60);
  assert.equal(secondsUntilGithubSync(started, new Date(started.getTime() + 119_999)), 1);
  assert.equal(secondsUntilGithubSync(started, new Date(started.getTime() + 120_000)), 0);
  assert.equal(secondsUntilGithubSync(started, at("23:00")), 0);

  // A page drawn while one is due, or in its first seconds, looks again for what it changes.
  const after = (seconds: number) => githubSyncUnderWay(started, new Date(started.getTime() + seconds * 1000));
  assert.equal(githubSyncUnderWay(null, started), true);
  assert.deepEqual([0, 9, 10, 60, 119, 120, 3_600].map(after), [true, true, false, false, false, true, true]);
});

test("a run looks back to the last one that worked, or to the connection, and a little further", () => {
  assert.deepEqual(githubSyncFloor({ syncedAt: at("12:30"), connectedAt: at("09:00") }), at("12:25"));
  assert.deepEqual(githubSyncFloor({ syncedAt: null, connectedAt: at("09:00") }), at("08:55"));
  assert.equal(githubSyncFloor({ syncedAt: null, connectedAt: null }), null);
});

/** A pull request as GitHub's API gives it. */
const apiPull = (fields: Record<string, unknown> = {}) => ({
  number: 12,
  title: "Dark and light mode",
  html_url: "https://github.com/acme/plans/pull/12",
  user: { login: "mona" },
  state: "open",
  draft: false,
  merged_at: null,
  closed_at: null,
  updated_at: "2026-12-22T12:00:00Z",
  body: null,
  head: { ref: "am-142-dark-and-light-mode" },
  ...fields,
});

test("turns GitHub's answers into open, draft, merged and closed", () => {
  const read = (fields: Record<string, unknown>) => {
    const record = readGithubRecord(apiPull(fields), "PULL_REQUEST", REPO);
    return record && [record.state, record.changedAt.toISOString().slice(11, 16)];
  };
  assert.deepEqual(read({}), ["OPEN", "12:00"]);
  assert.deepEqual(read({ draft: true }), ["DRAFT", "12:00"]);
  // GitHub says "closed" for both; only a merge has a time. A comment later doesn't change when it happened.
  const closed = { state: "closed", closed_at: "2026-12-22T10:00:00Z" };
  assert.deepEqual(read({ ...closed, merged_at: "2026-12-22T10:00:00Z" }), ["MERGED", "10:00"]);
  assert.deepEqual(read(closed), ["CLOSED", "10:00"]);
  assert.deepEqual(read({ ...closed, draft: true }), ["CLOSED", "10:00"]);
  assert.deepEqual(read({ state: "closed" }), ["CLOSED", "12:00"]);
});

test("an issue is open or closed, and names no task", () => {
  const issue = apiPull({ number: 7, html_url: "https://github.com/acme/plans/issues/7", body: "Fixes AM-142", head: undefined });
  const open = readGithubRecord(issue, "ISSUE", REPO);
  assert.equal(open?.state, "OPEN");
  assert.equal(open?.names.size, 0);
  assert.equal(readGithubRecord({ ...issue, state: "closed", closed_at: "2026-12-22T10:00:00Z" }, "ISSUE", REPO)?.state, "CLOSED");
});

test("an issue comes with what a task takes from it, a pull request doesn't (#488)", () => {
  const item = apiPull({ created_at: "2026-12-22T09:00:00Z", body: "Too bright", labels: [{ name: "bug" }], assignees: [{ login: "mona" }] });
  assert.deepEqual(readGithubRecord(item, "ISSUE", REPO)?.issue, { openedAt: at("09:00"), body: "Too bright", labels: ["bug"], assignees: ["mona"] });
  assert.equal("issue" in readGithubRecord(item, "PULL_REQUEST", REPO)!, false);
  assert.equal("issue" in readGithubRecord(apiPull(), "ISSUE", REPO)!, false);
});

test("keeps what a link shows, and only links to GitHub", () => {
  const record = readGithubRecord(apiPull({ body: "Fixes AM-7" }), "PULL_REQUEST", REPO);
  assert.deepEqual(record, {
    kind: "PULL_REQUEST",
    number: 12,
    url: "https://github.com/acme/plans/pull/12",
    title: "Dark and light mode",
    author: "mona",
    state: "OPEN",
    changedAt: at("12:00"),
    updatedAt: at("12:00"),
    mergedAt: null,
    names: new Map([
      [142, "mentions"],
      [7, "closes"],
    ]),
  });
  // A deleted account, and an address that isn't GitHub's.
  const odd = readGithubRecord(apiPull({ user: null, html_url: "javascript:alert(1)" }), "PULL_REQUEST", REPO);
  assert.equal(odd?.author, null);
  assert.equal(odd?.url, "https://github.com/acme/plans/pull/12");
  assert.equal(readGithubRecord(apiPull({ html_url: undefined }), "ISSUE", REPO)?.url, "https://github.com/acme/plans/issues/12");
  for (const broken of [null, "text", {}, apiPull({ number: "12" }), apiPull({ title: null }), apiPull({ updated_at: "soon" })]) {
    assert.equal(readGithubRecord(broken, "PULL_REQUEST", REPO), null);
  }
});

// ---- The plan ----------------------------------------------------------------------------------------------------------

const RULES: GithubSyncRules = { startOnOpen: true, finishOnMerge: true, floor: at("11:00") };
const task = (number: number, status: LinkableTask["status"] = "TODO", trashed = false): LinkableTask => ({ id: `task-${number}`, number, status, trashed });

function pull(number: number, description: string, fields: Record<string, unknown> = {}): GithubRecord {
  const value = apiPull({ number, title: `Pull ${number}`, html_url: `https://github.com/acme/plans/pull/${number}`, head: { ref: "work" }, body: description, ...fields });
  return readGithubRecord(value, "PULL_REQUEST", REPO)!;
}
const mergedAt = (time: string) => ({ state: "closed", merged_at: at(time).toISOString(), closed_at: at(time).toISOString(), updated_at: at(time).toISOString() });
const closedAt = (time: string) => ({ state: "closed", closed_at: at(time).toISOString(), updated_at: at(time).toISOString() });

/** The link a run made from `record` to the task, as the database has it. */
function linkOf(record: GithubRecord, number: number, fields: Partial<GithubLink> = {}): GithubLink {
  const { kind, number: item, url, title, author, state, changedAt } = record;
  return { id: `link-${item}-${number}`, taskId: `task-${number}`, kind, number: item, url, title, author, state, changedAt, closes: record.names.get(number) === "closes", pasted: false, follows: false, ...fields };
}

function plan(records: GithubRecord[], tasks: LinkableTask[], links: GithubLink[] = [], rules: Partial<GithubSyncRules> = {}) {
  return planGithubSync({ records, tasks, links, rules: { ...RULES, ...rules } });
}
const moves = (...args: Parameters<typeof plan>) => plan(...args).moves.map(({ taskId, status, pull: number }) => `${taskId} ${status} #${number}`);

test("an open pull request links to the tasks it names, and starts the ones to do", () => {
  const { create, update, remove, moves: moved } = plan([pull(12, "Fixes AM-1, see AM-2 and AM-3. Part of AM-4")], [task(1), task(2, "IN_PROGRESS"), task(3, "DONE"), task(4)]);
  assert.deepEqual(create.map(({ taskId, closes, pasted, state }) => [taskId, closes, pasted, state]), [
    ["task-1", true, false, "OPEN"],
    ["task-2", false, false, "OPEN"],
    ["task-3", false, false, "OPEN"],
    ["task-4", false, false, "OPEN"],
  ]);
  assert.deepEqual([update, remove], [[], []]);
  // "Part of" changes nothing on the task, as the help text says.
  assert.deepEqual(moved, [{ taskId: "task-1", status: "IN_PROGRESS", pull: 12, at: at("12:00") }]);
  // A draft is open too: someone is working on it.
  assert.deepEqual(moves([pull(12, "AM-1", { draft: true })], [task(1)]), ["task-1 IN_PROGRESS #12"]);
});

test("a pull request reaches only the tasks it's given: the connected project's", () => {
  const { create, moves: moved } = plan([pull(12, "Fixes AM-1 and AM-99")], [task(1)]);
  assert.deepEqual(create.map(({ taskId }) => taskId), ["task-1"]);
  assert.deepEqual(moved.map(({ taskId }) => taskId), ["task-1"]);
});

test("only a merge finishes a task, and only when the pull request says it fixes it", () => {
  const opened = pull(12, "Fixes AM-1. Part of AM-2, see AM-3");
  const tasks = [task(1, "IN_PROGRESS"), task(2, "IN_PROGRESS"), task(3, "IN_PROGRESS")];
  const links = [1, 2, 3].map((number) => linkOf(opened, number));
  const merged = plan([pull(12, "Fixes AM-1. Part of AM-2, see AM-3", mergedAt("12:30"))], tasks, links);
  assert.deepEqual(merged.moves, [{ taskId: "task-1", status: "DONE", pull: 12, at: at("12:30") }]);
  assert.deepEqual(merged.update.map(({ id, fields }) => [id, fields.state, fields.changedAt]), links.map(({ id }) => [id, "MERGED", at("12:30")]));
  assert.deepEqual([merged.create, merged.remove], [[], []]);
  // Closing it without merging moves nothing.
  const closed = plan([pull(12, "Fixes AM-1. Part of AM-2, see AM-3", closedAt("12:30"))], tasks, links);
  assert.deepEqual(closed.moves, []);
  assert.equal(closed.update[0].fields.state, "CLOSED");
});

test("a run that changed nothing plans nothing, and a task moved back by hand stays there", () => {
  const opened = pull(12, "Fixes AM-1");
  assert.deepEqual(plan([opened], [task(1, "IN_PROGRESS")], [linkOf(opened, 1)]), { create: [], update: [], remove: [], moves: [] });
  // Back to To do while it's open, then a new commit.
  const later = pull(12, "Fixes AM-1", { updated_at: "2026-12-22T12:40:00Z" });
  const pushed = plan([later], [task(1)], [linkOf(opened, 1)]);
  assert.deepEqual([pushed.moves, pushed.update.length], [[], 1]);
  // Reopened after the merge, then a comment on the pull request.
  const merged = pull(12, "Fixes AM-1", mergedAt("12:30"));
  assert.deepEqual(moves([merged], [task(1, "IN_PROGRESS")], [linkOf(merged, 1)]), []);
  // Closed and opened again: work starts again.
  const closed = linkOf(pull(12, "Fixes AM-1", closedAt("12:30")), 1);
  assert.deepEqual(moves([later], [task(1)], [closed]), ["task-1 IN_PROGRESS #12"]);
});

test("a merge from before the app was looking only links", () => {
  const before = pull(12, "Fixes AM-1", mergedAt("10:59"));
  assert.deepEqual(moves([before], [task(1)]), []);
  assert.equal(plan([before], [task(1)]).create[0].state, "MERGED");
  assert.deepEqual(moves([pull(12, "Fixes AM-1", mergedAt("11:00"))], [task(1)]), ["task-1 DONE #12"]);
  // A link seen open counts, however long ago the merge was: the project wasn't opened for a while.
  assert.deepEqual(moves([before], [task(1)], [linkOf(pull(12, "Fixes AM-1"), 1)]), ["task-1 DONE #12"]);
  assert.deepEqual(moves([pull(12, "Fixes AM-1", mergedAt("12:30"))], [task(1)], [], { floor: null }), []);
});

test("the project's switches turn each move off, and links stay", () => {
  const opened = pull(12, "Fixes AM-1");
  const merged = pull(12, "Fixes AM-1", mergedAt("12:30"));
  assert.deepEqual(moves([opened], [task(1)], [], { startOnOpen: false }), []);
  assert.deepEqual(moves([merged], [task(1)], [], { startOnOpen: false }), ["task-1 DONE #12"]);
  assert.deepEqual(moves([merged], [task(1)], [linkOf(opened, 1)], { finishOnMerge: false }), []);
  assert.equal(plan([opened], [task(1)], [], { startOnOpen: false }).create.length, 1);
});

test("links follow what the pull request says now; a pasted one stays until someone removes it", () => {
  const was = pull(12, "Fixes AM-1 and AM-2");
  const now = pull(12, "Part of AM-1");
  const edited = plan([now], [task(1), task(2)], [linkOf(was, 1), linkOf(was, 2)]);
  assert.deepEqual(edited.update.map(({ id, fields }) => [id, fields.closes]), [["link-12-1", false]]);
  assert.deepEqual(edited.remove, ["link-12-2"]);
  assert.deepEqual(edited.moves, []);

  const unnamed = pull(12, "Dark mode");
  const pasted = linkOf(unnamed, 1, { pasted: true });
  assert.deepEqual(plan([unnamed], [task(1)], [pasted]), { create: [], update: [], remove: [], moves: [] });
  // Once the pull request names the task, its words hold the link, and "Fixes" counts.
  const named = plan([pull(12, "Fixes AM-1", mergedAt("12:30"))], [task(1)], [pasted]);
  assert.deepEqual(named.update.map(({ fields }) => [fields.pasted, fields.closes, fields.state]), [[false, true, "MERGED"]]);
  assert.deepEqual(named.moves.map(({ status }) => status), ["DONE"]);
  // One that names no task finishes none, however it's linked.
  assert.deepEqual(moves([pull(12, "Dark mode", mergedAt("12:30"))], [task(1)], [pasted]), []);
});

test("pasting an address links the task, and an open pull request starts it", () => {
  const paste = (record: GithubRecord, tasks: LinkableTask[], links: GithubLink[] = []) => planGithubSync({ records: [record], tasks, links, rules: RULES, pastedTo: "task-1" });
  const open = paste(pull(12, "Dark mode"), [task(1)]);
  assert.deepEqual(open.create.map(({ taskId, pasted, closes }) => [taskId, pasted, closes]), [["task-1", true, false]]);
  assert.deepEqual(open.moves.map(({ status, pull: number }) => [status, number]), [["IN_PROGRESS", 12]]);
  // It names the task already, say from before the task came to the project: its words decide, as in a run.
  const named = paste(pull(12, "Part of AM-1. Fixes AM-2"), [task(1), task(2)]);
  assert.deepEqual(named.create.map(({ taskId, pasted, closes }) => [taskId, pasted, closes]), [["task-1", false, false], ["task-2", false, true]]);
  assert.deepEqual(named.moves.map(({ taskId }) => taskId), ["task-2"]);
  // Pasted again, nothing happens.
  const unnamed = pull(12, "Dark mode");
  assert.deepEqual(paste(unnamed, [task(1)], [linkOf(unnamed, 1, { pasted: true })]), { create: [], update: [], remove: [], moves: [] });
  assert.deepEqual(paste(pull(12, "Dark mode", mergedAt("12:30")), [task(1)]).moves, []);
});

test("several pull requests move a task in the order things happened", () => {
  const records = [pull(12, "Fixes AM-1", mergedAt("12:30")), pull(13, "Fixes AM-1", { updated_at: "2026-12-22T12:10:00Z" })];
  assert.deepEqual(moves(records, [task(1)]), ["task-1 IN_PROGRESS #13", "task-1 DONE #12"]);
  // Merged first and another still open: done stays done.
  assert.deepEqual(moves([pull(12, "Fixes AM-1", mergedAt("12:00")), pull(13, "AM-1", { updated_at: "2026-12-22T12:10:00Z" })], [task(1)]), ["task-1 DONE #12"]);
});

test("a task in the Trash keeps its links current and doesn't move", () => {
  const opened = pull(12, "Fixes AM-1");
  const merged = plan([pull(12, "Fixes AM-1", mergedAt("12:30"))], [task(1, "IN_PROGRESS", true)], [linkOf(opened, 1)]);
  assert.deepEqual(merged.moves, []);
  assert.equal(merged.update[0].fields.state, "MERGED");
});

test("a pasted issue follows its state and moves nothing", () => {
  const issue = (fields = {}) => readGithubRecord(apiPull({ number: 7, html_url: "https://github.com/acme/plans/issues/7", ...fields }), "ISSUE", REPO)!;
  const link = linkOf(issue(), 1, { pasted: true });
  const closed = plan([issue(closedAt("12:30"))], [task(1)], [link]);
  assert.deepEqual(closed.update.map(({ fields }) => [fields.kind, fields.state, fields.pasted]), [["ISSUE", "CLOSED", true]]);
  assert.deepEqual(closed.moves, []);
  // One nobody pasted has no link, whatever it says.
  assert.deepEqual(plan([issue({ body: "Fixes AM-1" })], [task(1)]).create, []);
});

test("a task that follows an issue is done once it's closed, and to do again when it's reopened (#488)", () => {
  const issue = (fields = {}) => readGithubRecord(apiPull({ number: 7, html_url: "https://github.com/acme/plans/issues/7", ...fields }), "ISSUE", REPO)!;
  const says = (records: GithubRecord[], tasks: LinkableTask[], links: GithubLink[], rules = {}) =>
    plan(records, tasks, links, rules).moves.map(({ taskId, status, issue: number, pull: byPull }) => `${taskId} ${status} ${byPull ? `PR #${byPull}` : `#${number}`}`);
  const open = linkOf(issue(), 1, { follows: true });
  const closed = linkOf(issue(closedAt("12:30")), 1, { follows: true });

  const closing = plan([issue(closedAt("12:30"))], [task(1)], [open]);
  assert.deepEqual(closing.moves, [{ taskId: "task-1", status: "DONE", issue: 7, at: at("12:30") }]);
  assert.deepEqual(closing.update.map(({ id, fields }) => [id, fields.state, fields.pasted]), [["link-7-1", "CLOSED", false]]);
  assert.deepEqual([closing.create, closing.remove], [[], []]);
  assert.deepEqual(says([issue({ updated_at: "2026-12-22T12:40:00Z" })], [task(1, "DONE")], [closed]), ["task-1 TODO #7"]);
  // A comment on it, open or closed, moves nothing.
  assert.deepEqual(says([issue({ updated_at: "2026-12-22T12:40:00Z" })], [task(1, "IN_PROGRESS")], [open]), []);
  assert.deepEqual(says([issue({ ...closedAt("12:30"), updated_at: "2026-12-22T12:50:00Z" })], [task(1, "DONE")], [closed]), []);

  // In the Trash too, so it's right when someone restores it.
  assert.deepEqual(says([issue(closedAt("12:30"))], [task(1, "TODO", true)], [open]), ["task-1 DONE #7"]);
  // The switches are for pull requests.
  assert.deepEqual(says([issue(closedAt("12:30"))], [task(1)], [open], { startOnOpen: false, finishOnMerge: false }), ["task-1 DONE #7"]);

  // A pull request works on it as on any other task: opened, it starts; merged, it's done, and so is the issue it closes.
  assert.deepEqual(says([pull(12, "Fixes AM-1. Fixes #7"), issue()], [task(1)], [open]), ["task-1 IN_PROGRESS PR #12"]);
  const merged = [pull(12, "Fixes AM-1. Fixes #7", mergedAt("12:30")), issue(closedAt("12:30"))];
  assert.deepEqual(says(merged, [task(1, "IN_PROGRESS")], [open, linkOf(pull(12, "Fixes AM-1"), 1)]), ["task-1 DONE #7"]);
  // One that only its pull request finished stays done while the issue is open: the issue has said nothing new.
  assert.deepEqual(says([issue({ updated_at: "2026-12-22T12:40:00Z" })], [task(1, "DONE")], [open]), []);
});

test("a task follows its issue until the link goes, whatever anyone pastes", () => {
  const issue = readGithubRecord(apiPull({ number: 7, html_url: "https://github.com/acme/plans/issues/7" }), "ISSUE", REPO)!;
  const link = linkOf(issue, 1, { follows: true });
  assert.deepEqual(plan([issue], [task(1)], [link]), { create: [], update: [], remove: [], moves: [] });
  assert.deepEqual(planGithubSync({ records: [issue], tasks: [task(1)], links: [link], rules: RULES, pastedTo: "task-1" }), { create: [], update: [], remove: [], moves: [] });
  // Pasted on another task, that one only shows it.
  const other = planGithubSync({ records: [issue], tasks: [task(1), task(2)], links: [link], rules: RULES, pastedTo: "task-2" });
  assert.deepEqual(other.create.map(({ taskId, pasted }) => [taskId, pasted]), [["task-2", true]]);
  assert.deepEqual([other.update, other.remove, other.moves], [[], [], []]);
});

test("the history says which pull request or issue did it", () => {
  assert.equal(githubVia(12), "GitHub (PR #12)");
  assert.equal(githubIssueVia(7), "GitHub (issue #7)");
  assert.equal(isGithubVia(githubVia(12)), true);
  assert.equal(isGithubVia(githubIssueVia(7)), true);
  for (const via of [null, "", "Claude", "GitHub", "GitHub (PR #12) helper", "GitHub (issue #7), Claude", "GitHub (commit #1)"]) assert.equal(isGithubVia(via), false, String(via));
});

test("Sync now says what came of it", () => {
  assert.equal(describeGithubSync({ links: 0, moved: 0 }), "Nothing new on GitHub.");
  assert.equal(describeGithubSync({ links: 1, moved: 0 }), "1 link updated.");
  assert.equal(describeGithubSync({ links: 3, moved: 1 }), "1 task moved, 3 links updated.");
  assert.equal(describeGithubSync({ links: 0, moved: 2 }), "2 tasks moved.");
  assert.equal(describeGithubSync({ added: 1, moved: 0, updated: 0, links: 0 }), "1 task added.");
  assert.equal(describeGithubSync({ added: 2, moved: 1, updated: 1, links: 2 }), "2 tasks added, 1 task moved, 1 task updated, 2 links updated.");
  // Failing checks that now have a task on offer, and offers that went (#491).
  assert.equal(describeGithubSync({ moved: 0, links: 0, failing: 1, passing: 0 }), "1 failing check found.");
  assert.equal(describeGithubSync({ moved: 0, links: 0, failing: 0, passing: 1 }), "1 check passes again.");
  assert.equal(describeGithubSync({ moved: 1, links: 0, failing: 2, passing: 3 }), "1 task moved, 2 failing checks found, 3 checks pass again.");
  assert.equal(changedByGithubSync({ added: 0, moved: 0, updated: 0, links: 0, failing: 0, passing: 0 }), false);
  const none = { moved: 0, links: 0 };
  for (const counts of [{ added: 1 }, { moved: 1 }, { updated: 1 }, { links: 1 }, { failing: 1 }, { passing: 1 }]) assert.equal(changedByGithubSync({ ...none, ...counts }), true);
  assert.equal(describeGithubWait(75), "GitHub was asked less than 2 minutes ago. You can sync again in 75 seconds.");
  assert.equal(describeGithubWait(1), "GitHub was asked less than 2 minutes ago. You can sync again in 1 second.");
});

test("the pages that show a connected project's tasks set off a run", () => {
  for (const page of ["/", "/tasks", "/board", "/today", "/events", "/events/calendar", "/roadmap"]) assert.deepEqual(githubSyncScopeOf(page), {}, page);
  assert.deepEqual(githubSyncScopeOf("/tasks/t1"), { taskId: "t1" });
  assert.deepEqual(githubSyncScopeOf("/projects/p1"), { projectId: "p1" });
  assert.deepEqual(githubSyncScopeOf("/projects/p1/board"), { projectId: "p1" });
  for (const page of ["", "/notes", "/projects", "/projects/", "/projects/p1/chat", "/projects/p1/board/x", "/tasks/t1/x", "/chats/p1", "//projects/p1"]) {
    assert.equal(githubSyncScopeOf(page), null, page);
  }
});
