"use client";

import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { followedIssue, followsIssueText, type ShownGithubLink, type TaskGithubLink } from "@/lib/github-links";

// A task that follows a GitHub issue (#488) has its title, description, status, labels and assignee from there, so each of
// them says where to change it, wherever the app would let someone change it otherwise.

/** The way to the issue. */
export function EditInGithub({ issue, className }: { issue: ShownGithubLink; className?: string }) {
  return (
    <a
      href={issue.url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 rounded text-xs font-medium text-muted outline-none hover:text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent max-sm:min-h-8",
        className,
      )}
    >
      Edit in GitHub
      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
      <span className="sr-only">(issue #{issue.number}, opens in a new tab)</span>
    </a>
  );
}

/** One of the task's properties, as the issue has it. */
export function FromIssue({ issue, children }: { issue: ShownGithubLink; children: ReactNode }) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-0.5 px-2 py-1.5 text-sm">
      <span className="flex min-w-0 max-w-full items-center gap-2">{children}</span>
      <EditInGithub issue={issue} />
    </div>
  );
}

/** Says why a task's status can't be changed here, with the way to its issue. False for a task that follows none, whose change can go ahead. */
export function sendToIssue(task: { title: string; links?: readonly TaskGithubLink[] }) {
  const issue = followedIssue(task.links);
  if (!issue) return false;
  toast.info(followsIssueText(task.title, issue.number), {
    action: { label: "Edit in GitHub", onClick: () => window.open(issue.url, "_blank", "noopener,noreferrer") },
  });
  return true;
}
