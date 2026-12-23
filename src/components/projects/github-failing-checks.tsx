"use client";

import { CircleX } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { changeGithub } from "@/components/projects/github-change";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { toast } from "@/components/ui/toaster";
import { useTodayKey, useUserTimeZone } from "@/components/user-time-zone";
import { cn } from "@/lib/cn";
import { checkRunUrl, checkTaskTitle, commitUrl, shortSha, type OfferedCheck } from "@/lib/github-checks-core";
import { dayAndTime } from "@/lib/github-links";
import { formatTaskNumber } from "@/lib/task-number";
import { notifyWorkspaceChanged } from "@/lib/workspace-events";

const linkClass = "hover:text-accent hover:underline";

function FailingCheck({ endpoint, repo, check, onGone }: { endpoint: string; repo: string; check: OfferedCheck; onGone: () => void }) {
  const router = useRouter();
  const timeZone = useUserTimeZone();
  const todayKey = useTodayKey();
  const titleId = useId();
  const [sending, setSending] = useState<"create" | "dismiss" | null>(null);
  const { runId, runNumber, name, branch, commitSha, commitTitle, failedAt, openTask } = check;
  const title = checkTaskTitle(name);

  /** Sends what the person chose. The answer comes once the offer is gone, and null when nothing came of it, which a toast has said. */
  async function send<Answer extends object>(choice: "create" | "dismiss", fallback: string) {
    setSending(choice);
    const result = await changeGithub<Answer>(`${endpoint}/checks/${runId}`, choice === "create" ? "POST" : "DELETE", {}, fallback);
    setSending(null);
    if (!result) return null;
    if ("error" in result) {
      toast.error(result.error);
      // Someone else was first, or a later run took its place.
      if (result.expired) onGone();
      return null;
    }
    onGone();
    return result.answer;
  }

  async function createTask() {
    const task = await send<{ id: string }>("create", "Couldn't create the task. Try again.");
    if (task) toast.success("Task created", { description: title, action: { label: "Open", onClick: () => router.push(`/tasks/${task.id}`) } });
  }

  async function dismiss() {
    if (await send("dismiss", "Couldn't dismiss it. Try again.")) toast.success("Check dismissed", { description: "It comes back only if a later run fails." });
  }

  return (
    <li className="flex flex-col gap-3 border-t border-line px-3 py-2.5 first:border-t-0 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <CircleX aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
        <div className="min-w-0 flex-1">
          <p id={titleId} className="text-sm font-medium wrap-anywhere">
            {title}
          </p>
          <div className="mt-0.5 grid grid-cols-1 gap-0.5 text-xs text-muted">
            <p className="wrap-anywhere">
              <a href={checkRunUrl(repo, runId)} target="_blank" rel="noopener noreferrer" className={cn(linkClass, "whitespace-nowrap underline")}>
                Run #{runNumber}
                <span className="sr-only"> (opens GitHub in a new tab)</span>
              </a>{" "}
              · {branch} · <span className="whitespace-nowrap">failed {dayAndTime(failedAt, timeZone, todayKey)}</span>
            </p>
            <p className="truncate">
              <a href={commitUrl(repo, commitSha)} target="_blank" rel="noopener noreferrer" className={cn(linkClass, "font-mono underline")}>
                {shortSha(commitSha)}
                <span className="sr-only"> (opens GitHub in a new tab)</span>
              </a>{" "}
              {commitTitle}
            </p>
            {openTask ? (
              <p>
                <Link href={`/tasks/${openTask.id}`} className={cn(linkClass, "whitespace-nowrap underline")}>
                  {formatTaskNumber(openTask.number)}
                </Link>{" "}
                is still open for an earlier failure.
              </p>
            ) : null}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 gap-2 max-sm:pl-[1.625rem]">
        <button type="button" onClick={() => void createTask()} disabled={sending !== null} aria-describedby={titleId} className={cn(uiPrimaryButtonClass, "px-3 py-1.5")}>
          {sending === "create" ? "Creating..." : "Create task"}
        </button>
        <button type="button" onClick={() => void dismiss()} disabled={sending !== null} aria-describedby={titleId} className={cn(uiButtonClass, "px-3 py-1.5")}>
          Dismiss
        </button>
      </div>
    </li>
  );
}

/**
 * The checks that fail on the default branch of the project's connected repository (#491), each with a task to fix it, which
 * anyone in the project can create or dismiss. Nothing while they pass.
 */
export function GithubFailingChecks({ endpoint, repo, checks }: { /** The project's GitHub route. */ endpoint: string; /** "owner/name" */ repo: string; checks: OfferedCheck[] }) {
  const router = useRouter();
  const headingId = useId();
  /** The runs that someone here just took care of, until the page comes again without them. */
  const [gone, setGone] = useState<string[]>([]);
  const offered = checks.filter((check) => !gone.includes(check.runId));
  if (offered.length === 0) return null;
  return (
    <div className="mt-4">
      <h3 id={headingId} className="text-sm font-semibold">
        Failing checks
      </h3>
      <ul aria-labelledby={headingId} className="mt-2 overflow-hidden rounded-xl border border-line bg-surface">
        {offered.map((check) => (
          <FailingCheck
            key={check.runId}
            endpoint={endpoint}
            repo={repo}
            check={check}
            onGone={() => {
              setGone((runs) => [...runs, check.runId]);
              router.refresh();
              notifyWorkspaceChanged();
            }}
          />
        ))}
      </ul>
    </div>
  );
}
