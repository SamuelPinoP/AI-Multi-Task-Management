/**
 * A task's pull requests and issues as pages show them (#283): their words, and the one icon a task's row or card has for
 * them. No server imports, so client components use it. What keeps them current is in src/lib/github-sync.ts.
 */
import type { GithubItemKind, GithubItemState } from "@/lib/github-sync-core";
import { dayKeyInZone, formatInstant } from "@/lib/user-time";

/** A task's link as the task routes give it (`taskInclude`). The fields are empty only on a link that isn't GitHub's. */
export type TaskGithubLink = {
  id: string;
  kind: GithubItemKind | "SOURCE";
  number: number | null;
  title: string | null;
  url: string;
  /** Who opened it on GitHub. */
  author: string | null;
  state: GithubItemState | null;
  closes: boolean;
  pasted: boolean;
  /** The task was made from this issue, or sent to GitHub as it (#490), and follows it (#488). */
  follows: boolean;
  changedAt: Date | string | null;
};

/** One to show: a pull request or an issue with everything there is to say about it. */
export type ShownGithubLink = TaskGithubLink & { kind: GithubItemKind; number: number; title: string; state: GithubItemState; changedAt: Date | string };

export function githubLinksOf(links: readonly TaskGithubLink[] | undefined, kind: GithubItemKind): ShownGithubLink[] {
  return (links ?? []).filter((link): link is ShownGithubLink => link.kind === kind && link.number !== null && link.title !== null && link.state !== null && link.changedAt !== null);
}

/** The issue a task follows (#488), if it does: its title, description, status, labels and assignee are changed on GitHub, not here. */
export function followedIssue(links: readonly TaskGithubLink[] | undefined): ShownGithubLink | null {
  return githubLinksOf(links, "ISSUE").find((link) => link.follows) ?? null;
}

/** Why one of those can't be changed here, for whoever tried. */
export function followsIssueText(title: string, issue: number) {
  return `“${title}” follows issue #${issue} on GitHub. Change its title, description, status, labels and assignee there.`;
}

/** The same when someone changed several tasks at once, for the ones among them that follow an issue. */
export function tasksFollowIssuesText(followers: readonly { title: string; issue: number }[]) {
  const [first, ...rest] = followers;
  if (rest.length === 0) return followsIssueText(first.title, first.issue);
  const others = rest.length === 1 ? `“${rest[0].title}”` : `${rest.length} other tasks`;
  return `“${first.title}” and ${others} follow issues on GitHub, so nothing changed. Change their status, labels and assignees there.`;
}

/** The state a task's row shows when it has several pull requests: the first of these that one of them is in. */
const LEADING: readonly GithubItemState[] = ["OPEN", "DRAFT", "MERGED", "CLOSED"];

/**
 * A row's or a card's one icon for a task's pull requests: whichever state says most about the work, an open one before a
 * merged one, with every pull request in the words. Null without any.
 */
export function pullRequestSummary(links: readonly TaskGithubLink[] | undefined): { state: GithubItemState; count: number; words: string } | null {
  const pulls = githubLinksOf(links, "PULL_REQUEST");
  const [first] = pulls;
  if (!first) return null;
  const counts = LEADING.map((state) => ({ state, count: pulls.filter((pull) => pull.state === state).length })).filter(({ count }) => count > 0);
  const words =
    pulls.length === 1
      ? `Pull request #${first.number}: ${first.state.toLowerCase()}`
      : `${pulls.length} pull requests: ${counts.map(({ state, count }) => `${count} ${state.toLowerCase()}`).join(", ")}`;
  return { state: counts[0].state, count: pulls.length, words };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A moment as people say it, in the reader's zone: "today at 3:42 PM", "yesterday at 9:05 AM", "Dec 20", "Dec 20, 2025". */
export function dayAndTime(value: Date | string, timeZone: string | null, todayKey: string) {
  const instant = new Date(value);
  const day = dayKeyInZone(timeZone, instant);
  const time = formatInstant(instant, timeZone, { hour: "numeric", minute: "2-digit" });
  if (day === todayKey) return `today at ${time}`;
  if (day === new Date(new Date(`${todayKey}T00:00:00Z`).getTime() - DAY_MS).toISOString().slice(0, 10)) return `yesterday at ${time}`;
  return formatInstant(instant, timeZone, { month: "short", day: "numeric", ...(day.slice(0, 4) === todayKey.slice(0, 4) ? {} : { year: "numeric" }) });
}

/** When a pull request or an issue last changed: "merged today at 3:42 PM", "updated Dec 20". */
export function describeGithubChange({ state, changedAt }: Pick<ShownGithubLink, "state" | "changedAt">, timeZone: string | null, todayKey: string) {
  const verb = state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : "updated";
  return `${verb} ${dayAndTime(changedAt, timeZone, todayKey)}`;
}
