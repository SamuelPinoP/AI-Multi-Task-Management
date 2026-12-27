import assert from "node:assert/strict";
import test from "node:test";
import { processorTime } from "../../tests/processor-time";
import { MAX_MENTIONED_TASKS, tasksNamedBy, visibleText, type TaskMention } from "./github-mentions";

/** What a pull request says about each task, as { 142: "closes" }. */
function named({ branch = "main", title = "", description = "" }: { branch?: string; title?: string; description?: string }) {
  return Object.fromEntries(tasksNamedBy({ branch, title, description }));
}
const inText = (description: string) => named({ description });

test("finds a task in the branch name, the title and the description", () => {
  assert.deepEqual(named({ branch: "am-142-dark-and-light-mode" }), { 142: "mentions" });
  assert.deepEqual(named({ branch: "samuel/AM-142" }), { 142: "mentions" });
  assert.deepEqual(named({ branch: "fix_am-142_dark_mode" }), { 142: "mentions" });
  assert.deepEqual(named({ title: "AM-142 Dark and light mode" }), { 142: "mentions" });
  assert.deepEqual(named({ title: "Dark mode (am-142)" }), { 142: "mentions" });
  assert.deepEqual(named({ description: "Adds dark mode, see AM-142." }), { 142: "mentions" });
  assert.deepEqual(named({ branch: "am-1-tokens", title: "AM-2 Tokens", description: "Fixes AM-3" }), { 1: "mentions", 2: "mentions", 3: "closes" });
});

test("nothing names a task by accident", () => {
  assert.deepEqual(named({ branch: "team-142", title: "Exam-142 and AM142", description: "Fixes #142, PM-142 and AM-142x" }), {});
  assert.deepEqual(named({}), {});
  // A branch only mentions, whatever words it's made of.
  assert.deepEqual(named({ branch: "fixes-am-142" }), { 142: "mentions" });
});

test("Fixes, Closes and Resolves mark the link as closing, in every form GitHub takes", () => {
  for (const word of ["close", "closes", "closed", "fix", "fixes", "fixed", "resolve", "resolves", "resolved", "FIXES", "Closes"]) {
    assert.deepEqual(inText(`${word} AM-142`), { 142: "closes" }, word);
    assert.deepEqual(named({ title: `${word} AM-142` }), { 142: "closes" }, `${word} in a title`);
  }
  assert.deepEqual(inText("Fixes: AM-142"), { 142: "closes" });
  assert.deepEqual(inText("This closes am-142."), { 142: "closes" });
  assert.deepEqual(inText("- [x] Resolves AM-142"), { 142: "closes" });
  assert.deepEqual(inText("**Fixes** AM-142"), { 142: "closes" });
  assert.deepEqual(inText("**Fixes:** AM-142"), { 142: "closes" });
  assert.deepEqual(inText("Fixes **AM-142**"), { 142: "closes" });
  assert.deepEqual(inText("Fixes [AM-142](https://example.com/t/142)"), { 142: "closes" });
  assert.deepEqual(inText("Fixes (AM-142)"), { 142: "closes" });
});

test("Part of and Refs only link, and any other word before a number is just a mention", () => {
  for (const words of ["Part of", "part  of", "PART OF", "Ref", "Refs", "References", "Refs:"]) assert.deepEqual(inText(`${words} AM-142`), { 142: "part-of" }, words);
  for (const words of ["Prefixes", "affixed", "enclosed", "fixing", "of", "a part, of", "After", "Fixes the bug of", "Fixes #12 for"]) {
    assert.deepEqual(inText(`${words} AM-142`), { 142: "mentions" }, words);
  }
  // The keyword is a word of its own even far into a long text, where only the end of it is read.
  assert.deepEqual(inText(`${"x".repeat(60)}fixes AM-142`), { 142: "mentions" });
  assert.deepEqual(inText(`${"x".repeat(60)} fixes AM-142`), { 142: "closes" });
  assert.deepEqual(inText(`${"é".repeat(33)}fixes AM-142`), { 142: "mentions" });
});

test("a list shares its keyword", () => {
  const closes = (...numbers: number[]) => Object.fromEntries(numbers.map((number) => [number, "closes"]));
  assert.deepEqual(inText("Fixes AM-1, AM-2 and AM-3"), closes(1, 2, 3));
  assert.deepEqual(inText("Fixes AM-1,AM-2,\nAM-3, and AM-4 & AM-5"), closes(1, 2, 3, 4, 5));
  assert.deepEqual(inText("Fixes [AM-1](https://example.com/t/1), **AM-2**"), closes(1, 2));
  assert.deepEqual(inText("Part of AM-1 and AM-2"), { 1: "part-of", 2: "part-of" });
  // The list ends with the sentence, or with other words.
  assert.deepEqual(inText("Fixes AM-1. AM-2 is next"), { 1: "closes", 2: "mentions" });
  assert.deepEqual(inText("Fixes AM-1, not AM-2"), { 1: "closes", 2: "mentions" });
  assert.deepEqual(inText("Fixes AM-1\nAM-2 comes later"), { 1: "closes", 2: "mentions" });
  assert.deepEqual(inText("Fixes AM-1, part of AM-2, closes AM-3"), { 1: "closes", 2: "part-of", 3: "closes" });
});

test("the strongest word wins, and Skip beats them all", () => {
  assert.deepEqual(named({ branch: "am-142-dark-mode", description: "Fixes AM-142" }), { 142: "closes" });
  assert.deepEqual(named({ branch: "am-142-dark-mode", description: "Part of AM-142" }), { 142: "part-of" });
  assert.deepEqual(named({ title: "Fixes AM-142", description: "Part of AM-142, see AM-142" }), { 142: "closes" });
  assert.deepEqual(named({ branch: "am-142-dark-mode", title: "Fixes AM-142", description: "Skip AM-142" }), {});
  assert.deepEqual(inText("Skip AM-1 and AM-2. Fixes AM-3"), { 3: "closes" });
});

test("code blocks, inline code and a template's hidden comments name nothing", () => {
  assert.deepEqual(inText("```\nFixes AM-1\n```\nFixes AM-2"), { 2: "closes" });
  assert.deepEqual(inText("```ts\nconst a = 1; // Fixes AM-1\n```\r\nFixes AM-2"), { 2: "closes" });
  assert.deepEqual(inText("~~~~\nAM-1\n~~~\nAM-2\n~~~~\nAM-3"), { 3: "mentions" });
  assert.deepEqual(inText("1. Steps:\n   ```sh\n   git switch am-1-x\n   ```\n2. Fixes AM-2"), { 2: "closes" });
  assert.deepEqual(inText("> ```\n> AM-1\n> ```\n\nAM-2"), { 2: "mentions" });
  // An open block runs to the end, as on GitHub.
  assert.deepEqual(inText("Fixes AM-2\n```\nAM-1"), { 2: "closes" });
  assert.deepEqual(inText("Write `Fixes AM-1` in the description. Fixes AM-2"), { 2: "closes" });
  assert.deepEqual(inText("``a ` Fixes AM-1`` and AM-2"), { 2: "mentions" });
  assert.deepEqual(inText("```Fixes AM-1``` AM-2"), { 2: "mentions" });
  assert.deepEqual(named({ title: "Explain `Fixes AM-1`" }), {});
  assert.deepEqual(inText("<!-- Write Fixes AM-1 when it finishes a task.\n\nPart of AM-3 otherwise. -->\nFixes AM-2"), { 2: "closes" });
  assert.deepEqual(inText("Fixes <!-- the number --> AM-2"), { 2: "closes" });
});

test("a stray backtick or an open comment hides nothing", () => {
  assert.deepEqual(inText("It`s ready.\n\nFixes AM-1\n\nThat`s all."), { 1: "closes" });
  // A code block ends the paragraph above it, so what's in the block can't close the backtick.
  assert.deepEqual(inText("It`s ready:\n```\nrun `x`\n```\n\nFixes AM-1"), { 1: "closes" });
  assert.deepEqual(inText("Fixes ` AM-1"), { 1: "mentions" });
  assert.deepEqual(inText("Escapes <!-- in titles. Fixes AM-1"), { 1: "closes" });
  assert.deepEqual(inText("Documents `<!--`. Fixes AM-1"), { 1: "closes" });
  assert.equal(visibleText("a `\n \n`b` c"), "a `\n \n  c");
});

test("one pull request links to 50 tasks at most: its branch's, then the first it names", () => {
  const all = Array.from({ length: 80 }, (_, index) => index + 1);
  const found = tasksNamedBy({ branch: "am-999", title: "", description: `Fixes ${all.map((number) => `AM-${number}`).join(", ")}` });
  assert.equal(found.size, MAX_MENTIONED_TASKS);
  assert.deepEqual([...found.keys()], [999, ...all.slice(0, MAX_MENTIONED_TASKS - 1)]);
  // Skipped ones don't use up the room.
  const skipping = tasksNamedBy({ branch: "am-999", title: "Skip AM-1, AM-2", description: all.slice(0, 51).map((number) => `AM-${number}`).join(" ") });
  assert.deepEqual([...skipping.keys()], [999, ...all.slice(2, 51)]);
});

test("a hostile description of GitHub's full length is read in no time", () => {
  const full = 65_536;
  const texts = [
    "`".repeat(full),
    "` ``".repeat(full / 4),
    "`\n".repeat(full / 2),
    Array.from({ length: 361 }, (_, index) => "`".repeat(index + 1)).join(" "),
    "<!--".repeat(full / 4),
    `fixes${" ".repeat(full)}`,
    `fixes ${"[".repeat(full)}`,
    "fixes:*_".repeat(full / 8),
    "[](".repeat(full / 3),
    "> - ".repeat(full / 4),
    "\n \t".repeat(full / 3),
    "```\n".repeat(full / 4),
    "part  of ".repeat(full / 9),
    "AM-1,".repeat(full / 5),
  ];
  for (const text of texts) {
    // The number makes it worth reading, first and last.
    const took = processorTime(() => tasksNamedBy({ branch: "x", title: "AM-7", description: `AM-8 ${text}`.slice(0, full - 6) + " AM-9" }));
    // The slowest takes about 60 ms. Looking for a comment's end again from every "<!--" would take 1,300.
    assert.ok(took < 500, `${JSON.stringify(text.slice(0, 12))} took ${Math.round(took)} ms of processor time`);
  }
});

test("reads a real pull request's description", () => {
  const says: Record<number, TaskMention> = named({
    branch: "claude/am-483-weekly-email",
    title: "Send a weekly summary by email (AM-483)",
    description: [
      "## Description",
      "",
      "<!-- What changed and why. \"Fixes AM-123\" only when this finishes the whole task. -->",
      "",
      "Fixes AM-483. Part of AM-450; the settings page (AM-490) comes later.",
      "",
      "```bash",
      "git switch am-999-other",
      "```",
      "",
      "- [x] The email has every task (`AM-1` to `AM-3` in the example).",
    ].join("\r\n"),
  });
  assert.deepEqual(says, { 483: "closes", 450: "part-of", 490: "mentions" });
});
