import assert from "node:assert/strict";
import test from "node:test";
import { processorTime } from "../../tests/processor-time";
import { issueAssignee, issueDescription, issueLabelNames, issuesSince, issueTitle, readGithubIssue, wholeSecond } from "./github-issues-core";
import { LABEL_NAME_MAX, LABELS_PER_TASK_MAX } from "./labels";
import { TASK_TITLE_MAX } from "./task-history";

test("reads what a task takes from one of GitHub's issues", () => {
  const issue = {
    created_at: "2026-12-22T12:00:00Z",
    body: "The page is **too bright**.",
    labels: [{ id: 1, name: "bug", color: "d73a4a" }, "good first issue", { name: null }, { name: "" }, null, 7],
    assignees: [{ login: "mona" }, { login: "hubot" }, null],
  };
  assert.deepEqual(readGithubIssue(issue), {
    openedAt: new Date("2026-12-22T12:00:00Z"),
    body: "The page is **too bright**.",
    labels: ["bug", "good first issue"],
    assignees: ["mona", "hubot"],
  });
  // GitHub gives null for an issue without a description.
  assert.deepEqual(readGithubIssue({ created_at: "2026-12-22T12:00:00Z", body: null }), { openedAt: new Date("2026-12-22T12:00:00Z"), body: "", labels: [], assignees: [] });
  // Without its time, nothing says that it's a new one.
  for (const created_at of [undefined, null, "soon", 5]) assert.equal(readGithubIssue({ created_at, body: "x" }), undefined);
});

test("only issues opened since the switch was turned on become tasks, in GitHub's order", () => {
  const opened = (number: number, time: string) => ({ number, issue: { openedAt: new Date(`2026-12-22T${time}Z`), body: "", labels: [], assignees: [] } });
  const records = [opened(9, "12:30:00"), opened(8, "12:00:07"), opened(3, "12:00:06"), opened(1, "08:00:00"), { number: 10 }];
  // Turned on 0.9 seconds into 12:00:07. GitHub gives whole seconds, so an issue opened right after says 12:00:07 too.
  const since = wholeSecond(new Date("2026-12-22T12:00:07.900Z"));
  assert.equal(since.toISOString(), "2026-12-22T12:00:07.000Z");
  // A pull request (#10) has no issue to make a task from.
  assert.deepEqual(issuesSince(records, since).map(({ number }) => number), [8, 9]);
  assert.deepEqual(issuesSince([], since), []);
});

test("a description stays the Markdown it is", () => {
  const body = "## Steps\n\n1. Open the *Tasks* page\n2. Press `N`\n\n- [ ] Fixed\n- [x] Confirmed\n\n> as [the docs](https://example.com/a_(b)) say\n\n| a | b |\n| - | - |\n| 1 | 2 |";
  assert.equal(issueDescription(body), body);
  assert.equal(issueDescription("One\r\nTwo\r\n"), "One\nTwo");
  assert.equal(issueDescription("  \n\n "), null);
  assert.equal(issueDescription(""), null);
  // PostgreSQL stores no NUL.
  assert.equal(issueDescription("a\0b"), "ab");
});

test("a template's hidden comments go, and the HTML of pictures and folded blocks becomes Markdown", () => {
  assert.equal(issueDescription("<!-- Thanks for reporting!\nDelete this. -->\n\n### What happened\n\n<!-- Be specific -->\n\nIt broke."), "### What happened\n\nIt broke.");
  assert.equal(issueDescription("<!-- Nothing else -->"), null);
  assert.equal(
    issueDescription('Look:\n\n<img width="1280" alt="The [dark] page" src="https://github.com/user-attachments/assets/0a1b" />\n\nToo dark.'),
    "Look:\n\n![The dark page](https://github.com/user-attachments/assets/0a1b)\n\nToo dark.",
  );
  assert.equal(issueDescription("<img src='https://example.com/a.png'>"), "![Image](https://example.com/a.png)");
  // Only a web address makes a picture, and one can't break out of its link.
  for (const src of ["javascript:alert(1)", "data:image/png;base64,AAAA", "/a.png", "https://example.com/a) [x](https://evil.example"]) {
    assert.equal(issueDescription(`Before <img src="${src}"> after`), "Before  after", src);
  }
  assert.equal(
    issueDescription("Failed.\n\n<details>\n<summary><b>Full log</b></summary>\n\n```\nnpm ERR!\n```\n\n</details>\n\nHelp!"),
    "Failed.\n\n**Full log**\n\n```\nnpm ERR!\n```\n\nHelp!",
  );
  assert.equal(issueDescription("<details open><summary>One</summary>1</details><details><summary></summary>2</details>"), "**One**\n\n1\n\n2");
  // Other HTML stays, and shows as the text it is.
  assert.equal(issueDescription("Press <kbd>N</kbd>"), "Press <kbd>N</kbd>");
});

test("a folded block's summary keeps its words and none of its tags, also where taking one out would make another", () => {
  const summary = (html: string) => issueDescription(`<details><summary>${html}</summary></details>`);
  assert.equal(summary("<b>Log</b>: <code>npm ci</code>, 3 < 5"), "**Log: npm ci, 3 < 5**");
  assert.equal(summary("<scr<b></b>ipt>One</scr<b></b>ipt> two"), "**One two**");
  assert.equal(summary("5 > 3 <<i>i</i>>is true"), "**5 > 3 is true**");
  assert.equal(summary("<b><i></i></b>"), null);
});

test("code in a description stays exactly as it was", () => {
  const block = "```html\n<!-- kept -->\n<img src=\"https://example.com/a.png\">\n\n\n\n<details><summary>x</summary></details>\n```";
  assert.equal(issueDescription(`Try this:\n\n${block}\n\n<!-- gone -->`), `Try this:\n\n${block}`);
  assert.equal(issueDescription("Use `<img src=\"https://example.com/a.png\">` or `<!-- this -->`."), "Use `<img src=\"https://example.com/a.png\">` or `<!-- this -->`.");
});

test("a stranger's longest description takes no time", () => {
  // GitHub's limit is 65,536 characters. Each of these made a pattern look again from every place.
  const texts = ["<img ", "<details>", "<summary>", "<summary><", "<!--", "`", "<img src=\"", "\n\n\n", "<img src=https://a ", "<summary></summary>", "[", "![", " <", "\0"];
  const longest = texts.map((text) => text.repeat(Math.ceil(65_536 / text.length)));
  for (const inside of ["<".repeat(65_000), "<x>".repeat(21_000), `${"<".repeat(32_500)}${">".repeat(32_500)}`]) longest.push(`<summary>${inside}</summary>`);
  for (const text of longest) {
    const took = processorTime(() => issueDescription(text));
    // The slowest takes about 20 ms. Looking for a ">" again from every "<img" would take 500.
    assert.ok(took < 250, `${JSON.stringify(text.slice(0, 20))} took ${Math.round(took)} ms of processor time`);
  }
});

test("a title is one line, and never empty", () => {
  assert.equal(issueTitle({ number: 12, title: "  Dark mode\tis\n too dark " }), "Dark mode is too dark");
  assert.equal(issueTitle({ number: 12, title: "a".repeat(TASK_TITLE_MAX + 5) }).length, TASK_TITLE_MAX);
  for (const title of ["", "  ", "\0"]) assert.equal(issueTitle({ number: 12, title }), "Issue #12");
});

test("labels keep their names as far as the app allows, each once in any case", () => {
  assert.deepEqual(issueLabelNames(["bug", "good  first\tissue", "Bug", " ", "\0"]), ["bug", "good first issue"]);
  // GitHub allows 50 characters. Two that start alike are one here.
  const long = "priority: ".padEnd(50, "x");
  assert.deepEqual(issueLabelNames([long, `${long.slice(0, LABEL_NAME_MAX)}y`]), [long.slice(0, LABEL_NAME_MAX)]);
  // A cut through an emoji takes all of it, or the database refuses the name.
  assert.deepEqual(issueLabelNames([`${"x".repeat(LABEL_NAME_MAX - 1)}🚀`]), ["x".repeat(LABEL_NAME_MAX - 1)]);
  const many = Array.from({ length: LABELS_PER_TASK_MAX + 5 }, (_, index) => `label ${index}`);
  assert.deepEqual(issueLabelNames(many), many.slice(0, LABELS_PER_TASK_MAX));
  assert.deepEqual(issueLabelNames([]), []);
});

test("the task goes to the member the issue is assigned to on GitHub, or to nobody", () => {
  const members = new Map([["mona", "member-1"], ["hubot", "member-2"]]);
  assert.equal(issueAssignee(["Mona"], members), "member-1", "GitHub's usernames are the same in any case");
  assert.equal(issueAssignee(["octocat", "hubot", "mona"], members), "member-2", "the first one who is a member");
  assert.equal(issueAssignee(["octocat"], members), null);
  assert.equal(issueAssignee([], members), null);
  // Whoever has it keeps it while they're one of the assignees.
  assert.equal(issueAssignee(["hubot", "mona"], members, "member-1"), "member-1");
  assert.equal(issueAssignee(["hubot"], members, "member-1"), "member-2");
  assert.equal(issueAssignee([], members, "member-1"), null);
});
