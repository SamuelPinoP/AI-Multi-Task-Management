"use client";

import { GitBranch, X } from "lucide-react";
import { Fragment, useState, type FormEvent, type ReactNode } from "react";
import { changeGithub } from "@/components/projects/github-change";
import { uiButtonClass } from "@/components/ui";
import { toast } from "@/components/ui/toaster";
import { useTodayKey, useUserTimeZone } from "@/components/user-time-zone";
import { cn } from "@/lib/cn";
import { describeGithubChange, githubLinksOf, type ShownGithubLink } from "@/lib/github-links";
import { useKeepDraft, useRestoreDraft } from "@/lib/local-drafts";
import { keptText, taskLinkBox } from "@/lib/local-drafts-core";
import { formatTaskNumber, taskClosingLine } from "@/lib/task-number";
import { useHydrated } from "@/lib/use-hydrated";
import { GithubStateIcon, GithubStatePill } from "./github-state";
import { taskCopyActions } from "./task-copy";
import type { Task } from "./types";

/** Words that stay on one line, such as "Fixes AM-142", which would break at its hyphen. */
function Whole({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap">{children}</span>;
}

function LinkList({ links, removable, removing, onRemove }: { links: ShownGithubLink[]; removable: boolean; removing: string | null; onRemove: (link: ShownGithubLink) => void }) {
  const timeZone = useUserTimeZone();
  const todayKey = useTodayKey();
  return (
    <ul className="overflow-hidden rounded-xl border border-line bg-surface">
      {links.map((link) => {
        const { id, kind, number, title, state, author, closes, pasted, follows, url } = link;
        const isPull = kind === "PULL_REQUEST";
        const role = isPull ? (closes ? "Closes this task" : "Part of this task") : follows ? "This task follows it" : null;
        const details = [author, role, describeGithubChange(link, timeZone, todayKey)].filter(Boolean);
        return (
          <li key={id} className="flex items-start gap-2.5 border-t border-line px-3 py-2.5 first:border-t-0">
            <GithubStateIcon kind={kind} state={state} className="mt-0.5 h-4 w-4" />
            <div className="min-w-0 flex-1">
              <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium wrap-anywhere hover:text-accent hover:underline">
                {title} <span className="font-normal text-muted">#{number}</span>
                <span className="sr-only">
                  {" "}
                  ({state.toLowerCase()} {isPull ? "pull request" : "issue"}, opens GitHub in a new tab)
                </span>
              </a>
              <p className="mt-0.5 text-xs text-muted">
                {details.map((detail, index) => (
                  <Fragment key={detail}>
                    {index > 0 ? " · " : null}
                    <Whole>{detail}</Whole>
                  </Fragment>
                ))}
              </p>
            </div>
            <GithubStatePill kind={kind} state={state} />
            {removable && pasted ? (
              <button
                type="button"
                onClick={() => onRemove(link)}
                disabled={removing !== null}
                aria-label={`Remove #${number} from this task`}
                className="-my-1 -mr-1.5 grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted outline-none hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60 max-sm:h-9 max-sm:w-9"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A task's pull requests (#283, design 8C), like the Development section of a GitHub issue: each with its state, whether
 * merging it finishes the task and when it last changed; how to link one, beside the branch name to copy; and a field
 * that links a pull request or an issue by its address. For tasks of a project connected to `repo`.
 */
export function TaskPullRequests({ task, repo, canEdit, onChange }: { task: Task; repo: string; canEdit: boolean; onChange: (task: Task) => void }) {
  const [address, setAddress] = useState("");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // In the page the server sent, the field takes typing once React has taken the page over (#669).
  const hydrated = useHydrated();
  useRestoreDraft(canEdit ? taskLinkBox(task.id) : null, keptText, (kept) => setAddress((current) => current || kept));
  useKeepDraft(canEdit ? taskLinkBox(task.id) : null, address.trim() ? address : null);

  const pulls = githubLinksOf(task.links, "PULL_REQUEST");
  const issues = githubLinksOf(task.links, "ISSUE");
  const id = formatTaskNumber(task.number);
  const endpoint = `/api/tasks/${task.id}/links`;

  async function add(event: FormEvent) {
    event.preventDefault();
    const url = address.trim();
    if (!url || adding) return;
    setAdding(true);
    setError(null);
    const result = await changeGithub<Task>(endpoint, "POST", { url }, "Couldn't add the link. Try again.");
    setAdding(false);
    if (!result) return;
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setAddress("");
    onChange(result.answer);
  }

  async function remove(link: ShownGithubLink) {
    setRemoving(link.id);
    const result = await changeGithub(`${endpoint}/${link.id}`, "DELETE", {}, "Couldn't remove the link. Try again.");
    setRemoving(null);
    if (!result) return;
    if ("error" in result) {
      toast.error(result.error);
      return;
    }
    onChange({ ...task, links: task.links?.filter((item) => item.id !== link.id) });
    toast.success("Link removed", { description: `${link.title} #${link.number}` });
  }

  const list = { removable: canEdit, removing, onRemove: (link: ShownGithubLink) => void remove(link) };
  return (
    <section aria-labelledby="pull-requests-heading" className="grid grid-cols-1 gap-2.5">
      <h2 id="pull-requests-heading" className="flex items-center gap-2 text-sm font-semibold">
        Pull requests
        <span className="rounded-full bg-sunken px-1.5 font-mono text-xs font-medium tabular-nums leading-5 text-muted">{pulls.length}</span>
      </h2>
      {pulls.length > 0 ? <LinkList links={pulls} {...list} /> : null}
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:gap-3">
        <button type="button" onClick={() => void taskCopyActions(task).copyBranch()} className={cn(uiButtonClass, "shrink-0 px-3 py-1.5 text-[0.8125rem]")}>
          <GitBranch aria-hidden="true" className="h-4 w-4 text-muted" />
          Copy branch name
        </button>
        <p className="min-w-0 text-xs leading-5 text-muted">
          Put <Whole>{id}</Whole> in the branch name, PR title or description. <Whole>&ldquo;{taskClosingLine(task.number)}&rdquo;</Whole> marks this task done when the PR merges;{" "}
          <Whole>&ldquo;Part of {id}&rdquo;</Whole> links it without changing it.
        </p>
      </div>
      {issues.length > 0 ? (
        <>
          <h3 className="mt-1.5 flex items-center gap-2 text-sm font-semibold">
            Issues
            <span className="rounded-full bg-sunken px-1.5 font-mono text-xs font-medium tabular-nums leading-5 text-muted">{issues.length}</span>
          </h3>
          <LinkList links={issues} {...list} />
        </>
      ) : null}
      {canEdit ? (
        <form onSubmit={add} className="grid grid-cols-1 gap-1.5">
          <div className="flex gap-2">
            <label htmlFor="task-github-link" className="sr-only">
              Link a pull request or an issue by its address
            </label>
            <input
              id="task-github-link"
              // Not type="url": its own message would hide the one that says which repository to paste from.
              inputMode="url"
              autoComplete="off"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                setError(null);
              }}
              disabled={!hydrated}
              aria-describedby={error ? "task-github-link-error" : undefined}
              aria-invalid={error ? true : undefined}
              placeholder={`Paste the address of a pull request or an issue in ${repo}`}
              className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/25"
            />
            <button type="submit" disabled={adding || !address.trim()} className={cn(uiButtonClass, "shrink-0")}>
              {adding ? "Linking..." : "Link"}
            </button>
          </div>
          {error ? (
            <p id="task-github-link-error" role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
