"use client";

import { CircleDot } from "lucide-react";
import { useState } from "react";
import { changeGithub } from "@/components/projects/github-change";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import type { ConnectedRepository } from "@/lib/github-connect-core";
import { githubLinksOf } from "@/lib/github-links";
import { notifyWorkspaceChanged } from "@/lib/workspace-events";
import type { Task } from "./types";

// "Send to GitHub" (#490), in a task's ⋯ menu on its page and on the Tasks page: opens an issue from the task in its
// project's repository. The issue can't be taken back from here, so a dialog says first where it goes and who reads it.

/** Whether a task's menu has it, for someone who can edit the task: its project is connected to `repository`, and the task has no issue yet. */
export function canSendToGithub(task: Pick<Task, "links">, repository: ConnectedRepository | null | undefined): repository is ConnectedRepository {
  return Boolean(repository) && githubLinksOf(task.links, "ISSUE").length === 0;
}

/** The menu's item, in a group of its own after the ones that copy. */
export function SendToGithubItem({ onSelect }: { onSelect: () => void }) {
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={onSelect}>
        <CircleDot />
        Send to GitHub
      </DropdownMenuItem>
    </>
  );
}

/** What becomes of the task's labels and its assignee, which GitHub may not have. */
function extrasText(task: Pick<Task, "labels" | "assignee">, syncIssues: boolean) {
  const labels = Boolean(task.labels?.length);
  if (!labels && !task.assignee) return null;
  const go = !task.assignee
    ? "Labels go along if the repository has them."
    : `${labels ? "Labels go along if the repository has them, and the assignee" : "The assignee goes along"} if they connected a GitHub account.`;
  return syncIssues ? `${go} What doesn't go along comes off the task.` : go;
}

export function SendToGithubDialog({
  task,
  repository,
  editing = false,
  saving = false,
  onClose,
  onSent,
}: {
  task: Omit<Task, "description">;
  repository: ConnectedRepository;
  /** Someone has a section of the description open to edit it, so the issue would come without what they typed. */
  editing?: boolean;
  /** A change to the task is on its way to the server, which has to be there first. */
  saving?: boolean;
  onClose: () => void;
  /** Gets the task as it is then, linked to its issue. */
  onSent: (task: Task) => void;
}) {
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { repo, syncIssues } = repository;
  const extras = extrasText(task, syncIssues);
  const waits = sending || editing || saving;

  async function send() {
    if (waits) return;
    setSending(true);
    setProblem(null);
    const result = await changeGithub<Task>(`/api/tasks/${task.id}/github-issue`, "POST", {}, "Couldn't send the task. Try again.");
    setSending(false);
    if (result && "error" in result) {
      setProblem(result.error);
      return;
    }
    onClose();
    if (!result) return;
    onSent(result.answer);
    notifyWorkspaceChanged();
    const [issue] = githubLinksOf(result.answer.links, "ISSUE");
    if (!issue) return;
    toast.success(`Sent to GitHub as issue #${issue.number}`, {
      description: issue.title,
      action: { label: "Open in GitHub", onClick: () => window.open(issue.url, "_blank", "noopener,noreferrer") },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent className="max-w-md grid-cols-1" hideClose={sending}>
        <DialogHeader>
          <DialogTitle>Send this task to GitHub?</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            This opens an issue in {repo} with the task&apos;s title and description. Everyone who can see the repository can read it.
          </DialogDescription>
        </DialogHeader>
        <p className="flex items-center gap-2.5 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm font-medium">
          <CircleDot aria-hidden="true" className="h-4 w-4 shrink-0 text-success" />
          <span className="truncate">{task.title}</span>
        </p>
        <div className="grid gap-1.5 text-sm text-muted">
          {extras ? <p>{extras}</p> : null}
          <p>
            {syncIssues
              ? "“Sync new issues” is on, so the task follows the issue: its title, description, status, labels and assignee then change on GitHub."
              : "“Sync new issues” is off, so the task links to the issue but doesn't follow it."}
          </p>
        </div>
        {editing ? <p className="text-sm font-medium">Save or cancel the section you&apos;re editing first, so the issue has it.</p> : null}
        {problem ? (
          <p role="alert" className="text-sm text-danger wrap-anywhere">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <button type="button" onClick={onClose} disabled={sending} className={uiButtonClass}>
            Cancel
          </button>
          {/* aria-disabled rather than disabled, so the button keeps the keyboard and can be pressed again after a problem. */}
          <button type="button" onClick={() => void send()} aria-disabled={waits || undefined} className={cn(uiPrimaryButtonClass, "aria-disabled:cursor-not-allowed aria-disabled:opacity-60")}>
            {sending ? "Sending..." : "Send to GitHub"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
