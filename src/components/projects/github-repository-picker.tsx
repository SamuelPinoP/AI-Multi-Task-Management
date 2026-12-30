"use client";

import { Globe, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { changeGithub } from "@/components/projects/github-change";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { orderGithubChoices } from "@/lib/github-connect-core";
import { matchPickerOption } from "@/lib/picker-match";

type Choice = { id: string; name: string; private: boolean };
type Choices = { username: string | null; repositories: Choice[]; truncated: boolean };

/**
 * Picks the project's repository after a trip to GitHub (#487), out of those that both the AI Multi app and the person's
 * own GitHub account can open. Type to narrow the list, arrows and Enter to choose, Escape to close.
 */
export function GithubRepositoryPicker({
  open,
  onOpenChange,
  endpoint,
  projectName,
  current,
  opening,
  onGoToGithub,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The project's GitHub route. */
  endpoint: string;
  /** A repository of the same name comes first. */
  projectName: string;
  /** The repository the project has now, which comes before any other: Reconnect usually picks it again. */
  current: string | null;
  /** GitHub is on its way. */
  opening: boolean;
  onGoToGithub: (step?: "install") => void;
  onConnected: (repo: string) => void;
}) {
  const [choices, setChoices] = useState<Choices | "expired" | "failed" | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/github/repositories", { signal: controller.signal });
        if (!response.ok) throw new Error();
        const body = (await response.json()) as Choices | { repositories: null };
        setChoices(body.repositories ? (body as Choices) : "expired");
      } catch {
        if (!controller.signal.aborted) setChoices("failed");
      }
    })();
    return () => controller.abort();
  }, [open]);

  async function choose(choice: Choice) {
    if (savingId) return;
    setSavingId(choice.id);
    setError(null);
    const result = await changeGithub<{ repo: string }>(endpoint, "PUT", { repositoryId: choice.id }, "Couldn't connect the repository. Try again.");
    setSavingId(null);
    if (!result) onOpenChange(false);
    else if ("answer" in result) onConnected(result.answer.repo);
    else if (result.expired) setChoices("expired");
    else setError(result.error);
  }

  const list = choices && typeof choices === "object" ? choices : null;
  const repositories = orderGithubChoices(list?.repositories ?? [], { current, projectName });
  const empty = list?.repositories.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Near the top, so a phone's keyboard covers neither the search box nor the first repositories. */}
      <DialogContent className="top-4 max-h-[calc(100dvh-2rem)] max-w-lg translate-y-0 grid-cols-1 gap-0 p-0 sm:top-[12vh]">
        <DialogHeader className="px-4 pb-3 pt-5 sm:px-6">
          <DialogTitle>Choose a repository</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            Everyone in this project will see its open pull requests, issues and failing checks, even when it&apos;s private.
            {current ? ` It takes the place of ${current}.` : ""}
          </DialogDescription>
        </DialogHeader>

        {choices === "expired" || choices === "failed" || empty ? (
          <div className="grid justify-items-start gap-3 border-t border-line px-4 py-5 sm:px-6">
            <p role="alert" className="text-sm">
              {choices === "expired"
                ? "The list from GitHub has expired."
                : choices === "failed"
                  ? "Your repositories couldn't be loaded."
                  : `AI Multi can't open any of ${list?.username ? `@${list.username}'s` : "your"} repositories yet. Choose which ones it can on GitHub.`}
            </p>
            <button type="button" onClick={() => onGoToGithub(empty ? "install" : undefined)} disabled={opening} className={uiPrimaryButtonClass}>
              {opening ? "Opening GitHub..." : empty ? "Choose repositories on GitHub" : "Get the list again"}
            </button>
          </div>
        ) : (
          <>
            <Command loop label="Search repositories" filter={(_value, search, keywords) => matchPickerOption(search, keywords)} className="h-auto border-t border-line">
              <CommandInput placeholder="Search repositories" className="max-sm:text-base" />
              <CommandList label="Repositories" aria-busy={!list} className="max-h-[min(45dvh,22rem)]">
                <CommandEmpty>{list ? "No repository matches." : "Loading your repositories..."}</CommandEmpty>
                {repositories.map((choice) => {
                  const Icon = choice.private ? Lock : Globe;
                  return (
                    <CommandItem
                      key={choice.id}
                      value={choice.id}
                      keywords={[choice.name, choice.name.split("/")[1]]}
                      disabled={savingId !== null}
                      onSelect={() => void choose(choice)}
                      className="max-sm:min-h-11"
                    >
                      <Icon aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{choice.name}</span>
                      <span className="shrink-0 text-xs text-muted">{savingId === choice.id ? "Connecting..." : choice.private ? "Private" : "Public"}</span>
                    </CommandItem>
                  );
                })}
              </CommandList>
            </Command>
            {error ? (
              <p role="alert" className="border-t border-line px-4 py-3 text-sm text-danger sm:px-6">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line px-4 py-3 text-sm text-muted sm:px-6">
              <p>
                {list?.truncated ? "GitHub has more than fit here. " : "Don't see it? "}
                {list?.username ? `You're @${list.username} on GitHub.` : ""}
              </p>
              <button type="button" onClick={() => onGoToGithub("install")} disabled={opening} className={cn(uiButtonClass, "px-3 py-1.5")}>
                {opening ? "Opening GitHub..." : "Choose repositories on GitHub"}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
