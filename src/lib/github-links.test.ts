import assert from "node:assert/strict";
import test from "node:test";
import { dayAndTime, describeGithubChange, githubLinksOf, pullRequestSummary, type TaskGithubLink } from "./github-links";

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
