"use client";

import { Import } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { describeImportProgress, describeImportResult, ImportProgress, ImportSummary } from "@/components/import/import-views";
import { useImport } from "@/components/import/use-import";
import { changeGithub } from "@/components/projects/github-change";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { describeIssueCount, describeTooManyIssues, ISSUE_SCOPES, issuesIn, type IssueCounts, type IssueScope } from "@/lib/github-import-core";
import type { ImportAnswer, ImportRun } from "@/lib/import/core";
import { notifyWorkspaceChanged } from "@/lib/workspace-events";

const SCOPES = Object.entries(ISSUE_SCOPES) as [IssueScope, string][];
const SCOPE_ISSUES: Record<IssueScope, string> = { open: "Open issues", closed: "Closed issues", all: "Open and closed issues" };

/**
 * "Import issues" (#489, design 7A), for the owner and admins of a connected project: a button in the GitHub panel, and one
 * dialog that asks which issues with their count, shows how far the import is, and says what became of them. An import that
 * was cancelled or left goes on from where it stopped.
 */
export function GithubImport({
  endpoint: githubEndpoint,
  repo,
  syncIssues,
  unfinished,
}: {
  /** The project's GitHub route. */
  endpoint: string;
  /** "owner/name" */
  repo: string;
  /** Whether "Sync new issues" is on: then the tasks follow their issues. */
  syncIssues: boolean;
  /** The project's import, when it isn't done yet. */
  unfinished: ImportRun | null;
}) {
  const router = useRouter();
  const endpoint = `${githubEndpoint}/import`;
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<IssueScope>("open");
  const [counts, setCounts] = useState<IssueCounts | { problem: string } | null>(null);

  const send = async (method: "POST" | "PATCH", body: Record<string, unknown>, fallback: string): Promise<ImportAnswer> => {
    const result = await changeGithub<{ run: ImportRun }>(endpoint, method, body, fallback);
    if (!result) return { problem: null };
    return "error" in result ? { problem: result.error } : result.answer.run;
  };
  const { run, state, problem, start, resume, cancel, clear } = useImport({
    unfinished,
    shown: open,
    nextPage: ({ id, position }) => send("PATCH", { id, position }, "Couldn't import the next issues. Try again."),
    onEnd: ({ created }) => {
      if (created === 0) return;
      router.refresh();
      notifyWorkspaceChanged();
    },
  });
  const running = state !== "idle";
  const view = running ? "running" : !run ? "choose" : run.finished ? "finished" : "stopped";

  async function count() {
    setCounts(null);
    const response = await fetch(endpoint).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { counts?: IssueCounts; error?: string } | null | undefined;
    if (response?.status === 401) setCounts({ problem: "Your session ended. Log in again to import issues." });
    else setCounts(body?.counts ?? { problem: body?.error ?? "Couldn't count the issues. Try again." });
  }

  function change(next: boolean) {
    // Escape is Cancel while it runs, and there's no way out until the last page is in.
    if (!next && running) return state === "running" ? cancel() : undefined;
    setOpen(next);
    if (next && !run) void count();
    // The next one starts with the choice again.
    if (!next && run?.finished) clear();
  }

  async function startOver() {
    const result = await changeGithub(endpoint, "DELETE", {}, "Couldn't start over. Try again.");
    if (result && "error" in result) toast.error(result.error);
    if (!result || "error" in result) return;
    clear();
    void count();
  }

  const known = counts && "open" in counts ? counts : null;
  const tooMany = known && describeTooManyIssues(known, scope);
  const total = known ? issuesIn(known, scope) : 0;
  // Until the server has the new import, it's this one.
  const shownRun: ImportRun = run ?? { id: "", scope, position: null, total, created: 0, skipped: 0, failed: 0, failures: [], finished: false };
  const which = `${SCOPE_ISSUES[shownRun.scope as IssueScope] ?? "Issues"} from ${repo}`;

  return (
    <>
      <button type="button" onClick={() => change(true)} className={cn(uiButtonClass, "px-3 py-1.5")}>
        <Import aria-hidden="true" className="h-4 w-4 text-muted" />
        {run && !run.finished ? "Resume import" : "Import issues"}
      </button>

      <Dialog open={open} onOpenChange={change}>
        <DialogContent
          className="max-w-md grid-cols-1"
          hideClose={running}
          onInteractOutside={(event) => {
            if (running) event.preventDefault();
          }}
        >
          <p role="status" className="sr-only">
            {view === "running" ? "Importing issues" : view === "stopped" ? `Import stopped: ${describeImportProgress(shownRun, "issues")}` : view === "finished" ? describeImportResult(shownRun) : ""}
          </p>
          {view === "choose" ? (
            <>
              <DialogHeader>
                <DialogTitle>Import issues</DialogTitle>
                <DialogDescription className="wrap-anywhere">
                  Each issue in {repo} becomes a task in this project, a closed one as Done. Issues that already did are skipped.
                </DialogDescription>
              </DialogHeader>
              <fieldset>
                <legend className="sr-only">Issues to import</legend>
                <div className="flex rounded-[0.625rem] bg-sunken p-[0.1875rem]">
                  {SCOPES.map(([value, label]) => (
                    <label
                      key={value}
                      className={cn(
                        "flex-1 cursor-pointer rounded-[0.4375rem] px-3 py-1.5 text-center text-sm font-medium transition-colors max-sm:py-2.5",
                        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent",
                        scope === value ? "bg-surface text-ink shadow-card" : "text-muted hover:text-ink",
                      )}
                    >
                      <input type="radio" name="import-issues" value={value} checked={scope === value} onChange={() => setScope(value)} autoFocus={scope === value} className="sr-only" />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-1.5 text-sm">
                <p role="status" className="font-medium">
                  {known ? describeIssueCount(known, scope) : counts ? "" : "Counting the issues..."}
                </p>
                {counts && "problem" in counts ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <p role="alert">{counts.problem}</p>
                    <button type="button" onClick={() => void count()} className={cn(uiButtonClass, "px-3 py-1.5")}>
                      Count again
                    </button>
                  </div>
                ) : null}
                <p className="text-muted">
                  {tooMany ??
                    (syncIssues
                      ? "“Sync new issues” is on, so the tasks follow their issues from then on."
                      : "“Sync new issues” is off, so the tasks don't follow their issues. They only link to them.")}
                </p>
                {problem ? (
                  <p role="alert" className="text-danger">
                    {problem}
                  </p>
                ) : null}
              </div>
              <DialogFooter>
                <button type="button" onClick={() => change(false)} className={uiButtonClass}>
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => start(() => send("POST", { scope }, "Couldn't start the import. Try again."))}
                  disabled={total === 0 || Boolean(tooMany)}
                  className={uiPrimaryButtonClass}
                >
                  Import
                </button>
              </DialogFooter>
            </>
          ) : view === "running" ? (
            <>
              <DialogHeader className="pr-0">
                <DialogTitle>Importing issues</DialogTitle>
                <DialogDescription>Keep this page open until it&apos;s done. If you leave, you can resume it later.</DialogDescription>
              </DialogHeader>
              <ImportProgress run={shownRun} items="issues" />
              <DialogFooter>
                <button type="button" autoFocus onClick={cancel} disabled={state === "stopping"} className={uiButtonClass}>
                  {state === "stopping" ? "Stopping..." : "Cancel"}
                </button>
              </DialogFooter>
            </>
          ) : view === "stopped" ? (
            <>
              <DialogHeader>
                <DialogTitle>Import not finished</DialogTitle>
                <DialogDescription className="wrap-anywhere">{which}. The tasks made so far stay, and Resume goes on from there.</DialogDescription>
              </DialogHeader>
              <ImportProgress run={shownRun} items="issues" />
              {problem ? (
                <p role="alert" className="text-sm text-danger">
                  {problem}
                </p>
              ) : null}
              <DialogFooter>
                <button type="button" onClick={() => void startOver()} className={uiButtonClass}>
                  Start over
                </button>
                <button type="button" autoFocus onClick={resume} className={uiPrimaryButtonClass}>
                  Resume
                </button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Import finished</DialogTitle>
                <DialogDescription className="wrap-anywhere">{which}.</DialogDescription>
              </DialogHeader>
              <ImportSummary run={shownRun} items="issues" />
              <DialogFooter>
                <button type="button" autoFocus onClick={() => change(false)} className={uiPrimaryButtonClass}>
                  Done
                </button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
