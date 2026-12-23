import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownText } from "@/components/markdown-text";
import { descriptionPreview, parseDescription } from "@/lib/description-sections";
import {
  checkRunUrl,
  checkTaskDescription,
  checkTaskTitle,
  planChecks,
  readCheckRun,
  readWorkflowNames,
  shortSha,
  type CheckRun,
  type KnownCheck,
} from "./github-checks-core";

const SHA = "598b4ae0d53602dac1dcf63e15db220d55d3ca2b";
/** A run of the workflow "CI" that failed on main, as GitHub lists it. */
const API_RUN = {
  id: 51429205248,
  name: "CI",
  head_branch: "main",
  head_sha: SHA,
  path: ".github/workflows/ci.yml",
  run_number: 812,
  event: "push",
  status: "completed",
  conclusion: "failure",
  workflow_id: 389953951,
  html_url: "https://github.com/acme/secret-plans/actions/runs/51429205248",
  updated_at: "2026-12-23T20:19:41Z",
  head_commit: { id: SHA, message: "Make the page blue (#12)\n\nIt was green." },
  repository: { id: 9001 },
  head_repository: { id: 9001 },
};
const RUN: CheckRun = {
  workflowId: "389953951",
  runId: "51429205248",
  runNumber: 812,
  failed: true,
  name: "CI",
  branch: "main",
  commitSha: SHA,
  commitTitle: "Make the page blue (#12)",
  endedAt: new Date("2026-12-23T20:19:41Z"),
};

test("a run on the default branch says whether its workflow passes there", () => {
  assert.deepEqual(readCheckRun(API_RUN), RUN);
  for (const conclusion of ["failure", "timed_out", "startup_failure"]) assert.equal(readCheckRun({ ...API_RUN, conclusion })?.failed, true, conclusion);
  assert.equal(readCheckRun({ ...API_RUN, conclusion: "success" })?.failed, false);
  for (const event of ["schedule", "workflow_dispatch", "dynamic", "merge_group"]) assert.ok(readCheckRun({ ...API_RUN, event }), event);
});

test("a run that was cancelled, skipped or still waits says nothing, and neither does a pull request's", () => {
  for (const conclusion of ["cancelled", "skipped", "neutral", "action_required", "stale", null, undefined]) assert.equal(readCheckRun({ ...API_RUN, conclusion }), null, String(conclusion));
  // GitHub lists a fork's under "main" when that's the fork's branch.
  for (const event of ["pull_request", "pull_request_target", "pull_request_review"]) assert.equal(readCheckRun({ ...API_RUN, event }), null, event);
  assert.equal(readCheckRun({ ...API_RUN, head_repository: { id: 666 } }), null);
  assert.equal(readCheckRun({ ...API_RUN, head_repository: null }), null);
});

test("an answer that isn't a run is left out", () => {
  for (const value of [null, undefined, "run", 5, {}, []]) assert.equal(readCheckRun(value), null);
  for (const field of ["id", "workflow_id", "run_number", "event", "head_branch", "head_sha", "updated_at"]) {
    for (const value of [null, undefined, {}]) assert.equal(readCheckRun({ ...API_RUN, [field]: value }), null, field);
  }
});

test("names and commits are kept on one line, as long as they fit", () => {
  const titled = (message: unknown) => readCheckRun({ ...API_RUN, head_commit: { message } })?.commitTitle;
  assert.equal(titled("\n\n  Fix \t the\u0000 build  \r\nMore"), "Fix the build");
  assert.equal(titled(null), "");
  assert.equal(readCheckRun({ ...API_RUN, head_commit: null })?.commitTitle, "");
  // A cut leaves whole characters.
  assert.equal(titled("👩‍🚀".repeat(200)), `${[..."👩‍🚀".repeat(200)].slice(0, 199).join("")}…`);
  assert.equal(titled("a".repeat(200)), "a".repeat(200));
  // GitHub calls a workflow without a name by its file.
  assert.equal(readCheckRun({ ...API_RUN, name: null })?.name, ".github/workflows/ci.yml");
});

test("a workflow goes by its own name, which its runs may not say", () => {
  const names = readWorkflowNames([{ id: 389953951, name: "CI" }, { id: 7, name: " Code \n QL " }, { id: "8", name: "x" }, { id: 9, name: "" }, { id: 10 }]);
  assert.deepEqual([...names], [["389953951", "CI"], ["7", "Code QL"]]);
  for (const value of [null, undefined, "x", {}]) assert.equal(readWorkflowNames(value).size, 0);
});

// ---- What a project offers -------------------------------------------------------------------------------------------

const run = (workflowId: string, runNumber: number, failed: boolean): CheckRun => ({ ...RUN, workflowId, runNumber, runId: `${workflowId}-${runNumber}`, failed });
const failed = (workflowId: string, runNumber: number) => run(workflowId, runNumber, true);
const passed = (workflowId: string, runNumber: number) => run(workflowId, runNumber, false);
const offered = (workflowId: string, runNumber: number): KnownCheck => ({ workflowId, runNumber, offered: true });
const handled = (workflowId: string, runNumber: number): KnownCheck => ({ workflowId, runNumber, offered: false });
/** What `planChecks` changes, as the runs' IDs. */
function plan(runs: CheckRun[], known: KnownCheck[] = []) {
  const { failing, passing } = planChecks(runs, known);
  return { failing: failing.map((each) => each.runId), passing: passing.map((each) => each.runId) };
}
const NOTHING = { failing: [], passing: [] };

test("a workflow is offered when its last run failed, whatever came before or in another one", () => {
  assert.deepEqual(plan([]), NOTHING);
  assert.deepEqual(plan([failed("ci", 2), passed("ci", 1)]), { failing: ["ci-2"], passing: [] });
  assert.deepEqual(plan([passed("ci", 2), failed("ci", 1)]), NOTHING);
  assert.deepEqual(plan([failed("ci", 9), failed("nightly", 3), passed("lint", 7), failed("ci", 8), failed("lint", 6)]), { failing: ["ci-9", "nightly-3"], passing: [] });
  // In whatever order GitHub lists them.
  assert.deepEqual(plan([failed("ci", 1), passed("ci", 2)]), NOTHING);
});

test("the same failure is offered once, whatever became of it", () => {
  for (const known of [offered("ci", 5), handled("ci", 5)]) {
    assert.deepEqual(plan([failed("ci", 5)], [known]), NOTHING);
    assert.deepEqual(plan([failed("ci", 6), failed("ci", 5)], [known]), { failing: ["ci-6"], passing: [] }, "a later one is another failure");
  }
  // While run 5 runs again, GitHub's list ends at the one before it.
  assert.deepEqual(plan([failed("ci", 4)], [handled("ci", 5)]), NOTHING);
});

test("an offer goes once a later run passes, or the same one when it's run again", () => {
  assert.deepEqual(plan([passed("ci", 6), failed("ci", 5)], [offered("ci", 5)]), { failing: [], passing: ["ci-6"] });
  assert.deepEqual(plan([passed("ci", 5)], [offered("ci", 5)]), { failing: [], passing: ["ci-5"] });
  // Not when another workflow passes, or the run before it did.
  assert.deepEqual(plan([passed("lint", 6)], [offered("ci", 5)]), NOTHING);
  assert.deepEqual(plan([passed("ci", 4)], [offered("ci", 5)]), NOTHING);
  // Nothing to take back once someone made the task or dismissed it.
  assert.deepEqual(plan([passed("ci", 6)], [handled("ci", 5)]), NOTHING);
  // GitHub lists its last runs only: a workflow that isn't among them stays as it was.
  assert.deepEqual(plan([], [offered("ci", 5)]), NOTHING);
});

// ---- What people see -------------------------------------------------------------------------------------------------

test("the task links to the run and names the commit", () => {
  assert.equal(checkTaskTitle("CI"), "Fix failing check: CI");
  assert.equal(shortSha(SHA), "598b4ae");
  assert.equal(checkRunUrl("acme/secret-plans", RUN.runId), API_RUN.html_url);
  const run = "[CI #812](https://github.com/acme/secret-plans/actions/runs/51429205248)";
  const commit = `[598b4ae](https://github.com/acme/secret-plans/commit/${SHA})`;
  // In a section, where the task's page shows links.
  assert.equal(checkTaskDescription(RUN, "acme/secret-plans"), `## Failed run\n\n${run} failed on main, at commit ${commit}: Make the page blue (#12)`);
  assert.equal(checkTaskDescription({ ...RUN, commitTitle: "" }, "acme/secret-plans"), `## Failed run\n\n${run} failed on main, at commit ${commit}.`);
});

test("someone else's words show in the task as they wrote them", () => {
  /** Text of the HTML that React writes, as people see it. */
  const read = (escaped: string) => escaped.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&amp;", "&");
  /** What the task's page shows in the section, and where its links go. */
  const shown = (words: Partial<CheckRun>) => {
    const { intro, sections } = parseDescription(checkTaskDescription({ ...RUN, ...words }, "acme/secret-plans"));
    assert.deepEqual([intro, ...sections.map((section) => section.title)], ["", "Failed run"]);
    const html = renderToStaticMarkup(createElement(MarkdownText, { text: sections[0].body }));
    assert.doesNotMatch(html, /<(?:img|b|strong|em|del|code|br|script)\b/);
    // React escapes every < and > of a text, so a text is all there is between two tags.
    const text = [...html.matchAll(/>([^<>]+)</g)].map(([, part]) => read(part)).join("");
    return { text: text.trim(), links: [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => read(href)) };
  };
  const links = [checkRunUrl("acme/secret-plans", RUN.runId), `https://github.com/acme/secret-plans/commit/${SHA}`];
  for (const words of [
    "](javascript:alert(1)) [x",
    "*Build* & **test** a*b*c",
    "__main__ _x_ user_id a__b _",
    "`npm ci` ``x`` `",
    "<b>bold</b> <script>x</script> <br>",
    "~~gone~~ ~x~",
    "&amp; &#42; &copy; A&B; a & b",
    "\\ \\_ \\[x\\]",
    "[x][y] [^1] ![x]",
    "# > - 1. | a | b |",
  ]) {
    assert.deepEqual(shown({ name: words, branch: words, commitTitle: words }), { text: `${words} #812 failed on ${words}, at commit 598b4ae: ${words}`, links }, words);
  }
  // An address is a link to itself, and never one behind other words.
  const evil = "https://evil.example/a_b?c=1&d=2";
  const { text, links: found } = shown({ commitTitle: `![pic](${evil}) [click](${evil}) ${evil}` });
  assert.ok(text.endsWith(`: ![pic](${evil}) [click](${evil}) ${evil}`), text);
  assert.deepEqual(new Set(found), new Set([...links, evil]));
  // Most titles need no backslash, which people would see when they edit the task.
  const title = "Rename user_id (#12): docs & tests, a -> b";
  assert.ok(checkTaskDescription({ ...RUN, commitTitle: title }, "acme/secret-plans").endsWith(`: ${title}`));
  // The app shows a tag as it's written anyway. GitHub, where a task can be sent as an issue (#490), wouldn't.
  assert.ok(checkTaskDescription({ ...RUN, commitTitle: "Add <img> tags" }, "acme/secret-plans").endsWith(": Add \\<img> tags"));
  // Lists show it on one line, without any backslash.
  const commitTitle = "Escape <b> & &amp; in [names]";
  assert.equal(descriptionPreview(checkTaskDescription({ ...RUN, commitTitle }, "acme/secret-plans")), `CI #812 failed on main, at commit 598b4ae: ${commitTitle}`);
});
