import assert from "node:assert/strict";
import test from "node:test";
import { processorTime } from "../../tests/processor-time";
import { describeSendProblem, ISSUE_BODY_MAX, ISSUE_TITLE_MAX, issueText, withoutSentLine, type GithubSendProblem } from "./github-send-core";

const APP = "https://app.example.test";
const LINE = `From AI Multi: [AM-142](${APP}/t/142)`;
const task = (title: string, description: string | null = null) => ({ number: 142, title, description });

test("an issue has the task's title and its description, then a line with the task's link (#490)", () => {
  const description = "Everywhere, **also** at night.\n\n## Steps\n\n- [x] Pick the colors\n- [ ] Try them";
  assert.deepEqual(issueText(task("Dark mode", description), APP), { title: "Dark mode", body: `${description}\n\n${LINE}` });
  for (const none of [null, ""]) assert.deepEqual(issueText(task("Dark mode", none), APP), { title: "Dark mode", body: LINE });
  // GitHub's titles are one line.
  assert.equal(issueText(task("  Dark\n mode "), APP)?.title, "Dark mode");
});

test("a title that's too long for an issue is cut, and starts the text in full", () => {
  const fits = "x".repeat(ISSUE_TITLE_MAX);
  assert.deepEqual(issueText(task(fits), APP), { title: fits, body: LINE });

  const long = `${"word ".repeat(60)}end`;
  assert.deepEqual(issueText(task(long, "More."), APP), { title: `${"word ".repeat(50)}word…`, body: `${long}\n\nMore.\n\n${LINE}` });

  // GitHub counts characters, and a cut never halves one: each of these is two of JavaScript's.
  const moons = "🌙".repeat(ISSUE_TITLE_MAX);
  assert.equal(issueText(task(moons), APP)?.title, moons);
  assert.equal(issueText(task(`${moons}🌙`), APP)?.title, `${"🌙".repeat(ISSUE_TITLE_MAX - 1)}…`);
});

test("more text than an issue takes makes none", () => {
  const room = ISSUE_BODY_MAX - LINE.length - 2;
  assert.equal(issueText(task("Dark mode", "x".repeat(room)), APP)?.body.length, ISSUE_BODY_MAX);
  assert.equal(issueText(task("Dark mode", "x".repeat(room + 1)), APP), null);
});

test("a task that follows its issue gets its description back without the line that links to it", () => {
  const sent = issueText(task("Dark mode", "Everywhere."), APP)!.body;
  assert.equal(withoutSentLine(sent, 142).trim(), "Everywhere.");
  // Whatever came before or after it on GitHub, with its line breaks, stays.
  assert.equal(withoutSentLine(`${sent}\r\n\r\nAlso in print.`.replace(/(?<!\r)\n/g, "\r\n"), 142).replace(/\s+/g, " "), "Everywhere. Also in print.");
  // Another task's says where the issue came from, and words that only look like it are someone's own.
  for (const kept of [sent.replaceAll("142", "141"), `See "${LINE}".`, "From AI Multi: AM-142", `> ${LINE}`]) assert.equal(withoutSentLine(kept, 142), kept);
});

test("a stranger's text can't make the search for that line slow", () => {
  const took = processorTime(() => {
    for (const unit of ["From AI Multi: [AM-1](", "From AI Multi: [AM-142](x\n", "\n", "From AI Multi: "]) {
      withoutSentLine(unit.repeat(Math.ceil(ISSUE_BODY_MAX / unit.length)), 142);
    }
  });
  assert.ok(took < 500, `took ${Math.round(took)} ms of processor time`);
});

test("each reason a task wasn't sent says what to do, and names the repository where that helps", () => {
  const named: GithubSendProblem[] = ["uninstalled", "suspended", "not-found", "not-included", "issues-off", "refused", "unconfirmed"];
  const others: GithubSendProblem[] = ["rate-limited", "unavailable", "rejected", "too-long"];
  const words = new Map([...named, ...others].map((problem) => [problem, describeSendProblem(problem, "acme/plans")]));
  for (const [problem, text] of words) {
    assert.match(text, /^[A-Z].*\.$/, problem);
    assert.equal(text.includes("acme/plans"), named.includes(problem), problem);
  }
  assert.match(words.get("too-long")!, /65,536 characters/);
  // Only when GitHub surely did nothing is "try again" the answer.
  assert.doesNotMatch(words.get("unconfirmed")!, /try again/i);
});
