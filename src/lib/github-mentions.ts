/**
 * Which tasks a pull request names, and what it says about each (#283): AM-142 in its branch name, title or description.
 * Linear's rules are the model. No server imports, so unit tests run it as it is.
 *
 * Anyone can open a pull request on a public repository, so the text is a stranger's: every step here takes time in
 * proportion to its length, and one pull request names only so many tasks.
 */
import { findTaskNumbers, taskNumberSpans } from "@/lib/task-number";

/**
 * - `closes`: "Fixes AM-142". Merging the pull request finishes the task.
 * - `mentions`: the number alone, as in the branch name. An open pull request starts the task.
 * - `part-of`: "Part of AM-142" or "Refs AM-142". It only links; the task stays as it is.
 */
export type TaskMention = "closes" | "mentions" | "part-of";

/** The most tasks one pull request links to: its branch's, then the first it names. A release's list fits; a prank stops here. */
export const MAX_MENTIONED_TASKS = 50;

/** GitHub's own limit on a description. */
const MAX_DESCRIPTION = 65_536;

const KEYWORDS: ReadonlyArray<[RegExp, TaskMention | "skip"]> = [
  [/^skip$/, "skip"],
  [/^(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)$/, "closes"],
  [/^(?:part\s+of|refs?|references)$/, "part-of"],
];

/** The words right before a number: a keyword, then at most a colon and the marks that make it bold or a link. */
const KEYWORD_BEFORE = /(?:^|[^\p{L}\p{N}])(part\s+of|\p{L}+)[*_~]{0,3}\s{0,3}:?[*_~]{0,3}\s{0,3}["'“‘([*_~]{0,4}$/iu;
/** More than the longest keyword with everything that may follow it. */
const KEYWORD_WINDOW = 40;

/** What stands between two numbers of one list: "Fixes AM-1, AM-2 and AM-3". */
const LIST_GAP = /^[)\]*_~"'”’]{0,4}\s{0,3}(?:,\s{0,3}(?:(?:and|&)\s{1,3})?|(?:and|&)\s{1,3})["'“‘([*_~]{0,4}$/i;
const LIST_WINDOW = 24;

/** The keyword that ends `text`, which comes right before a number. `cut` says that it starts in the middle of a longer text. */
function keywordAtEnd(text: string, cut: boolean) {
  const [, words] = KEYWORD_BEFORE.exec(cut ? text.replace(/^[\p{L}\p{N}]+/u, "") : text) ?? [];
  if (!words) return null;
  return KEYWORDS.find(([pattern]) => pattern.test(words.toLowerCase()))?.[1] ?? null;
}

/** Every number in `text` with what the words before it say. A list shares its first number's keyword. */
function mentionsIn(text: string) {
  const found: Array<{ number: number; says: TaskMention | "skip" }> = [];
  let read = 0;
  for (const { start, end, number } of taskNumberSpans(text)) {
    const previous = found.at(-1);
    const between = text.slice(read, start);
    const says =
      previous && between.length <= LIST_WINDOW && LIST_GAP.test(between)
        ? previous.says
        : (keywordAtEnd(between.slice(-KEYWORD_WINDOW), between.length > KEYWORD_WINDOW) ?? "mentions");
    found.push({ number, says });
    read = end;
  }
  return found;
}

const FENCE = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/;

/** The marks that open a code block on this line, or null. "```like this```" on one line is inline code. */
function fenceOn(line: string) {
  const [, fence, info] = FENCE.exec(line) ?? [];
  return fence && !(fence[0] === "`" && info.includes("`")) ? fence : null;
}

/** Where the line that `at` is on ends: its line break, or the end of the text. */
function endOfLine(text: string, at: number) {
  const newline = text.indexOf("\n", at);
  return newline === -1 ? text.length : newline;
}

/** Where the code block opened by `fence` ends: with the line that closes it, or with the text when none does. */
function endOfFence(text: string, from: number, fence: string) {
  for (let at = from; at < text.length; at = endOfLine(text, at) + 1) {
    const line = text.slice(at, endOfLine(text, at)).replace(/^[ \t>]+/, "").trimEnd();
    if (line.length >= fence.length && line === fence[0].repeat(line.length)) return endOfLine(text, at);
  }
  return text.length;
}

/** Where the paragraph that `at` is in ends: before an empty line or a code block. Inline code can't go past it. */
function endOfParagraph(text: string, at: number) {
  let end = endOfLine(text, at);
  while (end < text.length) {
    const line = text.slice(end + 1, endOfLine(text, end + 1));
    if (!line.trim() || fenceOn(line)) return end;
    end = endOfLine(text, end + 1);
  }
  return end;
}

/** Where inline code opened by `length` backticks ends: after the next run of exactly as many, or null when there's none. */
function endOfInlineCode(text: string, from: number, length: number, limit: number) {
  for (let at = text.indexOf("`", from); at !== -1 && at < limit; at = text.indexOf("`", at)) {
    let run = 1;
    while (text[at + run] === "`") run += 1;
    at += run;
    if (run === length) return at;
  }
  return null;
}

/** A stretch of Markdown: a code block, inline code, a hidden comment such as `<!-- Fixes AM-123 -->`, or anything else. */
export type MarkdownPart = { kind: "text" | "block" | "inline" | "comment"; text: string };

/** What someone wrote on GitHub in its parts, in order, with GitHub's own limit on its length. */
export function markdownParts(markdown: string): MarkdownPart[] {
  const text = markdown.slice(0, MAX_DESCRIPTION).replace(/\r\n?/g, "\n");
  const parts: MarkdownPart[] = [];
  let at = 0;
  const add = (kind: MarkdownPart["kind"], end: number) => {
    const last = parts.at(-1);
    const part = text.slice(at, end);
    if (kind === "text" && last?.kind === "text") last.text += part;
    else parts.push({ kind, text: part });
    at = end;
  };
  // Each is worked out once and kept: looking again for every backtick or "<!--" would take far too long on some texts.
  let paragraphEnd = -1;
  let commentsEnd = true;
  while (at < text.length) {
    const fence = at === 0 || text[at - 1] === "\n" ? fenceOn(text.slice(at, endOfLine(text, at))) : null;
    if (fence) {
      add("block", endOfFence(text, endOfLine(text, at) + 1, fence));
      continue;
    }
    if (commentsEnd && text.startsWith("<!--", at)) {
      const end = text.indexOf("-->", at + 4);
      if (end !== -1) {
        add("comment", end + 3);
        continue;
      }
      commentsEnd = false;
    }
    if (text[at] === "`") {
      if (paragraphEnd <= at) paragraphEnd = endOfParagraph(text, at);
      let run = 1;
      while (text[at + run] === "`") run += 1;
      const end = endOfInlineCode(text, at + run, run, paragraphEnd);
      if (end === null) add("text", at + run);
      else add("inline", end);
      continue;
    }
    add("text", at + 1);
  }
  return parts;
}

/**
 * A description as people read it on GitHub, as far as naming tasks goes: without code blocks, inline code and the hidden
 * comments of a template, and with a link's text in place of its Markdown.
 */
export function visibleText(markdown: string) {
  const visible = markdownParts(markdown).map(({ kind, text }) => (kind === "text" ? text : kind === "block" ? "" : " "));
  return visible.join("").replace(/\[([^[\]\n]*)\]\([^()\s]*\)/g, "$1");
}

/**
 * The tasks a pull request names, by number, with the strongest thing it says about each: "Skip AM-142" anywhere in its
 * title or description leaves the task out, even one its branch is named after; then "Fixes"; then "Part of"; then the
 * number alone. A branch name only ever mentions.
 */
export function tasksNamedBy(pull: { branch: string; title: string; description: string }): Map<number, TaskMention> {
  const skipped = new Set<number>();
  const named = new Map<number, TaskMention>();
  const strength: TaskMention[] = ["mentions", "part-of", "closes"];
  const add = (number: number, says: TaskMention) => {
    const known = named.get(number);
    if (!known || strength.indexOf(says) > strength.indexOf(known)) named.set(number, says);
  };
  // An underscore joins words, so fix_am-142 wouldn't hold the number as a word of its own.
  for (const number of findTaskNumbers(pull.branch.replaceAll("_", "-"))) add(number, "mentions");
  for (const text of [pull.title, pull.description]) {
    // Most name no task, and need no closer look.
    if (!findTaskNumbers(text).length) continue;
    for (const { number, says } of mentionsIn(visibleText(text))) {
      if (says === "skip") skipped.add(number);
      else add(number, says);
    }
  }
  return new Map([...named].filter(([number]) => !skipped.has(number)).slice(0, MAX_MENTIONED_TASKS));
}
