/**
 * Sending a task to GitHub as a new issue (#490), the parts without a server: what the issue says, and what to tell whoever
 * sent it when that doesn't work. src/lib/github-send.ts asks GitHub and links the task.
 */
import type { GithubProblem } from "@/lib/github-core";
import { formatTaskNumber, taskNumberPath } from "@/lib/task-number";

/** GitHub's own limits on an issue's title and on its text, in characters. */
export const ISSUE_TITLE_MAX = 256;
export const ISSUE_BODY_MAX = 65_536;

/** What a new issue says. The labels are ones the repository has, by the names it has for them, and the assignees GitHub usernames. */
export type IssueDraft = { title: string; body: string; labels: string[]; assignees: string[] };

/** The issue's last line: the task it came from, with the task's permanent address. */
const sentLine = (number: number, appUrl: string) => `From AI Multi: [${formatTaskNumber(number)}](${appUrl}${taskNumberPath(number)})`;
/** That line in an issue's text, with the task's number. */
const SENT_LINE = /^From AI Multi: \[AM-(\d{1,10})\]\([^()\s]*\)$/gm;

/**
 * An issue's text without the line above, for the task that it names: once that task follows the issue (#488), its description
 * needs no link to itself. The line stays when it names another task, as it says where the issue came from.
 */
export function withoutSentLine(body: string, number: number) {
  return body.replace(SENT_LINE, (line: string, named: string) => (Number(named) === number ? "" : line));
}

/**
 * The title and the text of a task's issue, or null when there's more text than GitHub takes. A task's description is
 * Markdown already. A title can be far longer than an issue's: that one is cut, and is whole in the text.
 */
export function issueText({ number, title, description }: { number: number; title: string; description: string | null }, appUrl: string) {
  const line = title.replace(/\s+/g, " ").trim();
  // By whole characters, as GitHub counts them, so a cut never leaves half an emoji.
  const characters = [...line];
  const cut = characters.length > ISSUE_TITLE_MAX;
  const body = [cut ? line : "", description ?? "", sentLine(number, appUrl)].filter(Boolean).join("\n\n");
  if (body.length > ISSUE_BODY_MAX) return null;
  return { title: cut ? `${characters.slice(0, ISSUE_TITLE_MAX - 1).join("").trimEnd()}…` : line, body };
}

/**
 * Why a task wasn't sent: what also keeps a repository from being read, or
 * - `issues-off`: the repository has its issues turned off;
 * - `refused`: GitHub lets nobody, or not this app, open one there, as in an archived repository;
 * - `rejected`: something in the issue isn't valid for GitHub;
 * - `too-long`: the description is longer than an issue can be;
 * - `unconfirmed`: GitHub was asked and nobody knows whether it did it.
 */
export type GithubSendProblem = GithubProblem | "issues-off" | "refused" | "rejected" | "too-long" | "unconfirmed";

/** The same for whoever sent the task, with what to do about it. */
export function describeSendProblem(problem: GithubSendProblem, repo: string) {
  switch (problem) {
    case "rate-limited":
      return "GitHub is limiting requests right now. Try again in a few minutes.";
    case "unavailable":
      return "GitHub couldn't be reached. Try again.";
    case "uninstalled":
      return `AI Multi was uninstalled on GitHub, so it can't open issues in ${repo}. The project's owner and admins can connect it again on the project's page.`;
    case "suspended":
      return `AI Multi is suspended on GitHub, so it can't open issues in ${repo} until the suspension is lifted there.`;
    case "not-found":
    case "not-included":
      return `AI Multi can't open issues in ${repo} any more. It was taken out of the repositories the app can open on GitHub, or deleted.`;
    case "issues-off":
      return `Issues are turned off in ${repo}. Turn them on in its settings on GitHub, then send the task again.`;
    case "refused":
      return `GitHub doesn't let AI Multi open issues in ${repo}. The repository may be archived.`;
    case "rejected":
      return "GitHub didn't accept the task as an issue. Check its title and description, then send it again.";
    case "too-long":
      return `The description is too long for an issue on GitHub, which takes ${ISSUE_BODY_MAX.toLocaleString("en-US")} characters. Shorten it, then send the task again.`;
    case "unconfirmed":
      return `GitHub didn't confirm the new issue, so it may be there already. Look in ${repo} before you send the task again.`;
  }
}
