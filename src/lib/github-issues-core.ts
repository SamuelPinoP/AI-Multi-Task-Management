/**
 * Tasks that follow a connected repository's issues (#488), the parts without a server: which issues become tasks, and
 * what a task takes from its issue. src/lib/github-issues.ts writes it to the database.
 *
 * On a public repository anyone can open an issue, so its words are a stranger's: every step here takes time in
 * proportion to their length.
 */
import { markdownParts } from "@/lib/github-mentions";
import { LABEL_NAME_MAX, LABELS_PER_TASK_MAX, labelNameKey } from "@/lib/labels";
import { TASK_TITLE_MAX } from "@/lib/task-history";

/** What a task takes from an issue, besides what a link shows of it. Names are as GitHub has them. */
export type GithubIssue = { openedAt: Date; body: string; labels: string[]; assignees: string[] };

type ApiIssue = { created_at?: unknown; body?: unknown; labels?: unknown; assignees?: unknown };

/** The texts in one of GitHub's lists: labels by `name`, people by `login`. */
function textsIn(list: unknown, key: "name" | "login") {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown) => {
    // A label can come as only its name.
    const value = item && typeof item === "object" ? (item as Record<string, unknown>)[key] : item;
    return typeof value === "string" && value ? [value] : [];
  });
}

/** Reads the rest of one of GitHub's issues; undefined without a time it was opened at, which says whether it becomes a task. */
export function readGithubIssue({ created_at, body, labels, assignees }: ApiIssue): GithubIssue | undefined {
  const openedAt = new Date(typeof created_at === "string" ? created_at : "");
  if (Number.isNaN(openedAt.getTime())) return undefined;
  return { openedAt, body: typeof body === "string" ? body : "", labels: textsIn(labels, "name"), assignees: textsIn(assignees, "login") };
}

/** The start of the second `time` is in. GitHub gives times in whole seconds, so an issue opened right after the switch was turned on can seem older than it. */
export const wholeSecond = (time: Date) => new Date(Math.floor(time.getTime() / 1000) * 1000);

/** The issues among `records` that become tasks when nothing says they did already: those opened since the switch was turned on, in GitHub's order. */
export function issuesSince<Record extends { number: number; issue?: GithubIssue }>(records: readonly Record[], since: Date) {
  return records
    .filter((record): record is Record & { issue: GithubIssue } => record.issue !== undefined && record.issue.openedAt >= since)
    .sort((a, b) => a.number - b.number);
}

// ---- What the task takes ---------------------------------------------------------------------------------------------

const attribute = (tag: string, name: "src" | "alt") => {
  const [, double, single, bare] = new RegExp(`\\s${name}\\s?=\\s?(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag) ?? [];
  return double ?? single ?? bare ?? "";
};

/** `<img src="…">`, as GitHub writes a pasted picture, in Markdown. One without a web address goes. */
function imageMarkdown(tag: string) {
  const src = attribute(tag, "src").trim();
  if (!/^https?:\/\/[^\s<>()]+$/i.test(src)) return "";
  return `![${attribute(tag, "alt").replace(/[[\]\\\s]+/g, " ").trim() || "Image"}](${src})`;
}

/**
 * What a bit of HTML says. A tag goes with whatever is inside it, another tag too: taking out only the inner one could leave a
 * new tag, as in `<scr<b>ipt>`. A "<" that nothing closes stays.
 */
function withoutTags(html: string) {
  const kept: string[] = [];
  const opened: number[] = [];
  for (const part of html.split(/([<>])/)) {
    const start = part === ">" ? opened.pop() : undefined;
    if (start === undefined) {
      if (part === "<") opened.push(kept.length);
      kept.push(part);
    } else {
      kept.length = start;
    }
  }
  return kept.join("");
}

/** Folded blocks (`<details>`) with their summary in bold above the rest: nothing folds inside a task's description. */
function unfolded(text: string) {
  const opened = text.replace(/<\/?details\b[^<>]*>/gi, "\n\n");
  const lower = opened.toLowerCase();
  let result = "";
  let at = 0;
  for (const { index, 0: tag } of opened.matchAll(/<summary\b[^<>]*>/gi)) {
    if (index < at) continue;
    const end = lower.indexOf("</summary>", index);
    if (end === -1) break;
    const summary = withoutTags(opened.slice(index + tag.length, end)).trim();
    result += `${opened.slice(at, index)}\n\n${summary ? `**${summary}**` : ""}\n\n`;
    at = end + "</summary>".length;
  }
  return result + opened.slice(at);
}

/**
 * An issue's description as a task has it: the same Markdown, without the hidden comments of a template, and with the HTML
 * people write most in issues, pictures and folded blocks, in Markdown too. The app shows HTML as the text it is. Code stays
 * as it was. Null for none.
 */
export function issueDescription(body: string): string | null {
  let description = "";
  for (const { kind, text } of markdownParts(body.replaceAll("\0", ""))) {
    if (kind === "comment") continue;
    const part = kind === "text" ? unfolded(text.replace(/<img\b[^<>]*>/gi, imageMarkdown)).replace(/\n{3,}/g, "\n\n") : text;
    // What a comment or a tag left leaves one empty line at most.
    description += description.endsWith("\n\n") ? part.replace(/^\n+/, "") : part;
  }
  return description.trim() || null;
}

/** An issue's title as a task has it: one line. GitHub allows 256 characters, far fewer than a task. */
export function issueTitle({ number, title }: { number: number; title: string }) {
  return title.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, TASK_TITLE_MAX).trim() || `Issue #${number}`;
}

/** The name one of GitHub's labels has here: as long as a label's can be. GitHub allows 50 characters. A cut never leaves half an emoji. */
export function issueLabelName(label: string) {
  return label.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, LABEL_NAME_MAX).replace(/[\uD800-\uDBFF]$/, "").trim();
}

/** An issue's labels by the names they have here, each once whatever its case, as many as a task takes. */
export function issueLabelNames(labels: readonly string[]) {
  const names = new Map<string, string>();
  for (const name of labels.map(issueLabelName)) {
    if (name && !names.has(labelNameKey(name))) names.set(labelNameKey(name), name);
  }
  return [...names.values()].slice(0, LABELS_PER_TASK_MAX);
}

/**
 * Who has the task: the project's member the issue is assigned to, by the GitHub username they connected with, or nobody.
 * A task has one assignee and an issue up to ten, so whoever has it keeps it while they're one of them. `members` has each
 * one's ID by username, in lower case.
 */
export function issueAssignee(assignees: readonly string[], members: ReadonlyMap<string, string>, current: string | null = null) {
  const matches = assignees.flatMap((login) => members.get(login.toLowerCase()) ?? []);
  return current && matches.includes(current) ? current : (matches[0] ?? null);
}
