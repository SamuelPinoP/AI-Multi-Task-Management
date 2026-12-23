import assert from "node:assert/strict";
import test from "node:test";
import { dayAndTime, describeGithubChange, followedIssue, followsIssueText, githubLinksOf, pullRequestSummary, tasksFollowIssuesText, type TaskGithubLink } from "./github-links";

const link = (fields: Partial<TaskGithubLink>): TaskGithubLink => ({
  id: "link",
  kind: "PULL_REQUEST",
  number: 12,
  title: "Fix the signup email",
  url: "https://github.com/mona/plans/pull/12",
  author: "mona",
  state: "OPEN",
  closes: true,
  pasted: false,
  follows: false,
  changedAt: "2026-12-22T15:00:00.000Z",
  ...fields,
});

test("a task's pull requests and issues show apart, and where the task came from doesn't", () => {
  const source: TaskGithubLink = { ...link({ kind: "SOURCE", url: "https://example.com/spec" }), number: null, title: null, author: null, state: null, changedAt: null };
  const links = [link({ number: 12 }), link({ kind: "ISSUE", number: 3 }), source];
  assert.deepEqual(githubLinksOf(links, "PULL_REQUEST").map(({ number }) => number), [12]);
  assert.deepEqual(githubLinksOf(links, "ISSUE").map(({ number }) => number), [3]);
  assert.deepEqual(githubLinksOf(undefined, "PULL_REQUEST"), []);
});

test("a task follows the issue it was made from, not one someone pasted (#488)", () => {
  const made = link({ id: "made", kind: "ISSUE", number: 3, follows: true });
  const pasted = link({ id: "pasted", kind: "ISSUE", number: 4, pasted: true });
  assert.equal(followedIssue([link({}), pasted, made])?.id, "made");
  assert.equal(followedIssue([link({}), pasted]), null);
  assert.equal(followedIssue([]), null);
  assert.equal(followedIssue(undefined), null);
  assert.equal(followsIssueText("Too bright", 3), "“Too bright” follows issue #3 on GitHub. Change its title, description, status, labels and assignee there.");
  const followers = [{ title: "Too bright", issue: 3 }, { title: "Too dark", issue: 4 }, { title: "Too slow", issue: 5 }];
  assert.equal(tasksFollowIssuesText(followers.slice(0, 1)), followsIssueText("Too bright", 3));
  assert.equal(tasksFollowIssuesText(followers.slice(0, 2)), "“Too bright” and “Too dark” follow issues on GitHub, so nothing changed. Change their status, labels and assignees there.");
  assert.equal(tasksFollowIssuesText(followers), "“Too bright” and 2 other tasks follow issues on GitHub, so nothing changed. Change their status, labels and assignees there.");
});

test("one icon stands for a task's pull requests, an open one first", () => {
  assert.equal(pullRequestSummary([]), null);
  assert.equal(pullRequestSummary(undefined), null);
  assert.equal(pullRequestSummary([link({ kind: "ISSUE" })]), null);
  assert.deepEqual(pullRequestSummary([link({ state: "MERGED" })]), { state: "MERGED", count: 1, words: "Pull request #12: merged" });
  assert.deepEqual(pullRequestSummary([link({ state: "MERGED" }), link({ state: "CLOSED" }), link({ state: "OPEN" }), link({ state: "MERGED" })]), {
    state: "OPEN",
    count: 4,
    words: "4 pull requests: 1 open, 2 merged, 1 closed",
  });
  assert.equal(pullRequestSummary([link({ state: "CLOSED" }), link({ state: "DRAFT" })])?.state, "DRAFT");
  assert.equal(pullRequestSummary([link({ state: "CLOSED" }), link({ state: "MERGED" })])?.state, "MERGED");
});

test("a change is dated as people say it, in the reader's zone", () => {
  const at = "2026-12-22T15:42:00.000Z";
  assert.equal(dayAndTime(at, "America/New_York", "2026-12-22"), "today at 10:42 AM");
  // Already the next day in Tokyo.
  assert.equal(dayAndTime(at, "Asia/Tokyo", "2026-12-23"), "today at 12:42 AM");
  assert.equal(dayAndTime(at, "UTC", "2026-12-23"), "yesterday at 3:42 PM");
  assert.equal(dayAndTime(at, null, "2027-01-01"), "Dec 22, 2026");
  assert.equal(dayAndTime(at, "UTC", "2026-12-24"), "Dec 22");
  assert.equal(dayAndTime("2025-12-31T12:00:00.000Z", "UTC", "2026-01-01"), "yesterday at 12:00 PM");
  assert.equal(describeGithubChange({ state: "MERGED", changedAt: at }, "UTC", "2026-12-22"), "merged today at 3:42 PM");
  assert.equal(describeGithubChange({ state: "CLOSED", changedAt: new Date(at) }, "UTC", "2026-12-24"), "closed Dec 22");
  assert.equal(describeGithubChange({ state: "DRAFT", changedAt: at }, "UTC", "2026-12-24"), "updated Dec 22");
});
