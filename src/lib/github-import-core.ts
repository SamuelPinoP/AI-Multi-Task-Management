/**
 * Importing the issues a connected repository already has (#489), the parts that the panel's dialog and the server share:
 * what someone can choose, and the words for how many issues that is. The importer itself is in src/lib/import/, and
 * GitHub's side of it in src/lib/github-import.ts.
 */
import { IMPORT_MAX_ITEMS } from "@/lib/import/core";

/** This source among a project's imports. */
export const GITHUB_IMPORT = "github";

/** Which issues to import, in GitHub's words, and what the dialog calls them. */
export const ISSUE_SCOPES = { open: "Open", closed: "Closed", all: "Both" } as const;
export type IssueScope = keyof typeof ISSUE_SCOPES;

export function readIssueScope(value: unknown): IssueScope | null {
  return typeof value === "string" && Object.hasOwn(ISSUE_SCOPES, value) ? (value as IssueScope) : null;
}

/** How many issues a repository has. */
export type IssueCounts = { open: number; closed: number };

export function issuesIn({ open, closed }: IssueCounts, scope: IssueScope) {
  return { open, closed, all: open + closed }[scope];
}

/** The count for the current choice: "96 open issues". */
export function describeIssueCount(counts: IssueCounts, scope: IssueScope) {
  const count = issuesIn(counts, scope);
  return `${count === 0 ? "No" : count.toLocaleString("en-US")} ${scope === "all" ? "" : `${scope} `}${count === 1 ? "issue" : "issues"}`;
}

/** Why one import can't take that many, with the narrower choice that it can take; null when it can. */
export function describeTooManyIssues(counts: IssueCounts, scope: IssueScope) {
  if (issuesIn(counts, scope) <= IMPORT_MAX_ITEMS) return null;
  const fits = (choice: "open" | "closed") => counts[choice] > 0 && counts[choice] <= IMPORT_MAX_ITEMS;
  const limit = `One import takes up to ${IMPORT_MAX_ITEMS.toLocaleString("en-US")} issues.`;
  if (scope === "all" && fits("open") && fits("closed")) return `${limit} Import the open ones, then the closed ones.`;
  if (scope !== "open" && fits("open")) return `${limit} Choose Open, which has ${counts.open.toLocaleString("en-US")}.`;
  if (scope === "all" && fits("closed")) return `${limit} Choose Closed, which has ${counts.closed.toLocaleString("en-US")}.`;
  return limit;
}
