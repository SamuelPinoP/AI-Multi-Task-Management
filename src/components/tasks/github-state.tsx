import { CircleCheck, CircleDot, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import { cn } from "@/lib/cn";
import { pullRequestSummary, type TaskGithubLink } from "@/lib/github-links";
import type { GithubItemKind, GithubItemState } from "@/lib/github-sync-core";

/** GitHub's own colors for what became of a pull request (#283): green open, gray draft, purple merged, red closed. */
const STATES = {
  OPEN: { label: "Open", icon: GitPullRequest, color: "text-success", pill: "bg-success-soft text-success" },
  DRAFT: { label: "Draft", icon: GitPullRequestDraft, color: "text-muted", pill: "bg-sunken text-muted" },
  MERGED: { label: "Merged", icon: GitMerge, color: "text-merged", pill: "bg-merged-soft text-merged" },
  CLOSED: { label: "Closed", icon: GitPullRequestClosed, color: "text-danger", pill: "bg-danger-soft text-danger" },
};

/** An issue's. A closed one is done, so GitHub shows it in the purple of a merge. */
const ISSUE_STATES = {
  OPEN: { ...STATES.OPEN, icon: CircleDot },
  CLOSED: { ...STATES.MERGED, label: "Closed", icon: CircleCheck },
};

const lookOf = (kind: GithubItemKind, state: GithubItemState) => (kind === "ISSUE" ? ISSUE_STATES[state === "CLOSED" ? "CLOSED" : "OPEN"] : STATES[state]);

/** The state as an icon only: whatever stands beside it says it in words. */
export function GithubStateIcon({ kind, state, className }: { kind: GithubItemKind; state: GithubItemState; className?: string }) {
  const { icon: Icon, color } = lookOf(kind, state);
  return <Icon aria-hidden="true" className={cn("shrink-0", color, className)} />;
}

export function GithubStatePill({ kind, state, className }: { kind: GithubItemKind; state: GithubItemState; className?: string }) {
  const { label, pill } = lookOf(kind, state);
  return <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-2xs font-semibold", pill, className)}>{label}</span>;
}

/** A task's pull requests on its row or its board card: one icon in the color of the state that matters most, and how many when there are several. */
export function PullRequestBadge({ links, className }: { links: readonly TaskGithubLink[] | undefined; className?: string }) {
  const summary = pullRequestSummary(links);
  if (!summary) return null;
  return (
    <span title={summary.words} className={cn("inline-flex shrink-0 items-center gap-0.5 font-mono text-2xs tabular-nums text-muted", className)}>
      <GithubStateIcon kind="PULL_REQUEST" state={summary.state} className="h-3.5 w-3.5" />
      {summary.count > 1 ? <span aria-hidden="true">{summary.count}</span> : null}
      <span className="sr-only">{summary.words}</span>
    </span>
  );
}
