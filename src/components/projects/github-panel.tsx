"use client";

import { ExternalLink, GitPullRequest, CircleDot, Lock, RefreshCw, Star, GitFork } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { changeGithub } from "@/components/projects/github-change";
import { GithubFailingChecks } from "@/components/projects/github-failing-checks";
import { GithubImport } from "@/components/projects/github-import";
import { GithubRepositoryPicker } from "@/components/projects/github-repository-picker";
import { uiButtonClass, uiCardClass, uiPrimaryButtonClass } from "@/components/ui";
import { HelpTip } from "@/components/ui/help-tip";
import { SwitchTrack } from "@/components/ui/switch";
import { toast } from "@/components/ui/toaster";
import { useTodayKey, useUserTimeZone } from "@/components/user-time-zone";
import { cn } from "@/lib/cn";
import type { OfferedCheck } from "@/lib/github-checks-core";
import { describeGithubArrival, type GithubArrival } from "@/lib/github-connect-core";
import { githubRepoUrl, needsGithubReconnect, type GithubItem, type GithubProblem, type GithubSummary } from "@/lib/github-core";
import { dayAndTime } from "@/lib/github-links";
import type { GithubSyncRules } from "@/lib/github-sync-core";
import type { ImportRun } from "@/lib/import/core";
import { notifyWorkspaceChanged } from "@/lib/workspace-events";

type PanelData = { summary?: GithubSummary; problem?: GithubProblem; message?: string; syncedAt?: string | null };
/** The project's repository, and whether it's connected through the AI Multi app or linked by its public address. */
type Linked = { repo: string | null; connected: boolean };

const sameLink = (a: Linked, b: Linked) => a.repo === b.repo && a.connected === b.connected;

/** The project's switches: whether new issues become tasks (#488), and what pull requests do to tasks (#283). */
type Rules = Pick<GithubSyncRules, "startOnOpen" | "finishOnMerge"> & { syncIssues: boolean };

const RULES = ["syncIssues", "startOnOpen", "finishOnMerge"] as const;
const sameRules = (a: Rules, b: Rules) => RULES.every((name) => a[name] === b[name]);

/** The later of two of the project's syncs, as ISO times. */
const later = (a: string | null, b: string | null | undefined) => (b && (!a || b > a) ? b : a);

const fieldClass =
  "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none transition-colors placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/25";

function formatDay(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(date);
}

function ItemList({ title, icon: Icon, items, empty }: { title: string; icon: typeof CircleDot; items: GithubItem[]; empty: string }) {
  return (
    <div className="min-w-0">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Icon aria-hidden="true" className="h-4 w-4 text-muted" />
        {title}
      </h3>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="mt-2">
          {items.map((item) => (
            <li key={item.number} className="border-t border-line py-2 first:border-t-0">
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block truncate text-sm font-medium hover:text-accent hover:underline"
              >
                #{item.number} {item.title}
              </a>
              <p className="text-xs text-muted">
                {item.draft ? "Draft · " : ""}
                {item.author ? `${item.author} · ` : ""}
                {item.updatedAt ? `updated ${formatDay(item.updatedAt)}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One of the project's switches: what happens on GitHub, what it does to the task, and whether it's on. `help` is a "?" that says more. */
function RuleSwitch({ name, effect, help, on, onChange }: { name: string; effect: string; help?: ReactNode; on: boolean; onChange: (() => void) | null }) {
  const id = useId();
  return (
    <li className="flex items-center justify-between gap-4 border-b border-line py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <p id={`${id}-name`} className="text-sm font-medium">
            {name}
          </p>
          {help}
        </div>
        <p id={`${id}-effect`} className="mt-0.5 text-xs text-muted">
          {effect}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-effect`}
        disabled={!onChange}
        onClick={() => onChange?.()}
        className="-m-1.5 shrink-0 rounded-full p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
      >
        <SwitchTrack on={on} />
      </button>
    </li>
  );
}

/**
 * The project's GitHub repository with its open pull requests and issues, on the project page. The owner links a public
 * one by its address (SMART-12). With the AI Multi app set up, the owner and admins connect any repository they can open
 * on GitHub, private ones too, and disconnect it (#487). A connected repository's new issues become tasks (#488) and its
 * pull requests move the tasks they name (#283), as three switches say, and anyone in the project can sync them now (design 6B).
 * The owner and admins import the issues it already has (#489). Checks that fail on its default branch come with a task to
 * fix them (#491).
 */
export function GithubPanel({
  projectId,
  projectName,
  repo: initialRepo,
  connected: initialConnected,
  rules: initialRules,
  followers,
  failingChecks,
  unfinishedImport,
  syncedAt: initialSyncedAt,
  canLink,
  canConnect,
  arrival,
}: {
  projectId: string;
  projectName: string;
  repo: string | null;
  connected: boolean;
  rules: Rules;
  /** How many of the project's tasks follow an issue, which ends once "Sync new issues" is turned off. */
  followers: number;
  /** The checks that fail on its default branch and still wait for someone to create the task or dismiss it. */
  failingChecks: OfferedCheck[];
  /** An import of its issues that hasn't finished yet. */
  unfinishedImport: ImportRun | null;
  /** When its pull requests last reached the tasks. */
  syncedAt: string | null;
  /** The owner: links and unlinks a public repository. */
  canLink: boolean;
  /** The owner and admins, when the AI Multi app is set up here. */
  canConnect: boolean;
  /** How the trip to GitHub that just ended went. */
  arrival: GithubArrival | null;
}) {
  const router = useRouter();
  const timeZone = useUserTimeZone();
  const todayKey = useTodayKey();
  const endpoint = `/api/projects/${projectId}/github`;
  const initial = { repo: initialRepo, connected: initialConnected };
  const [linked, setLinked] = useState<Linked>(initial);
  const [syncedAt, setSyncedAt] = useState(initialSyncedAt);
  // When someone else changes the repository, the page comes again with the new one (#496).
  const [seen, setSeen] = useState<Linked>(initial);
  if (!sameLink(seen, initial)) {
    setSeen(initial);
    if (!sameLink(linked, initial)) {
      setLinked(initial);
      setSyncedAt(initialSyncedAt);
    }
  }
  // The same goes for a switch or a sync of theirs.
  const [rules, setRules] = useState(initialRules);
  const [seenRules, setSeenRules] = useState(initialRules);
  if (!sameRules(seenRules, initialRules)) {
    setSeenRules(initialRules);
    setRules(initialRules);
  }
  const [seenSync, setSeenSync] = useState(initialSyncedAt);
  if (seenSync !== initialSyncedAt) {
    setSeenSync(initialSyncedAt);
    setSyncedAt(later(syncedAt, initialSyncedAt));
  }
  const { repo, connected } = linked;
  const [loaded, setLoaded] = useState<{ of: Linked; data: PanelData } | null>(null);
  const data = loaded?.of === linked ? loaded.data : null;

  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(canConnect && arrival === "choose");
  const [opening, setOpening] = useState(false);
  const [confirming, setConfirming] = useState<"disconnect" | "stop-issues" | null>(null);
  const [notice, setNotice] = useState(canConnect ? describeGithubArrival(arrival) : "");
  /** Whether each switch is being saved. One for each: flipping a switch counts while another is still being saved. */
  const [savingRules, setSavingRules] = useState<Partial<Record<keyof Rules, boolean>>>({});
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("");
  const section = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!linked.repo) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(endpoint, { signal: controller.signal });
        const body = (await response.json().catch(() => null)) as (PanelData & { error?: string }) | null;
        if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't load the repository.");
        setLoaded({ of: linked, data: body });
        setSyncedAt((at) => later(at, body.syncedAt));
      } catch (loadError) {
        if (controller.signal.aborted) return;
        setLoaded({ of: linked, data: { message: loadError instanceof Error ? loadError.message : "Couldn't load the repository." } });
      }
    })();
    return () => controller.abort();
  }, [endpoint, linked]);

  // Back from GitHub: the panel is far down the page, and the address shouldn't say so again on a reload. The router changes
  // it, not `history`: the next refresh, as after connecting, would otherwise open the page as another one, from its top.
  useEffect(() => {
    if (!arrival) return;
    section.current?.scrollIntoView({ block: "center" });
    const url = new URL(window.location.href);
    url.searchParams.delete("github");
    router.replace(url.pathname + url.search, { scroll: false });
  }, [arrival, router]);

  // Back from GitHub with the browser's Back button, which can show this page as it was left.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) setOpening(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  async function link(event: FormEvent) {
    event.preventDefault();
    if (!canLink) return;
    setSaving(true);
    setError(null);
    const result = await changeGithub<{ repo: string; checked: boolean }>(endpoint, "PUT", { repo: input }, "Couldn't link the repository.");
    setSaving(false);
    if (!result) return;
    if ("error" in result) {
      setError(result.error);
      return;
    }
    const { repo: name, checked } = result.answer;
    setLinked({ repo: name, connected: false });
    setInput("");
    setNotice("");
    toast.success("Repository linked", {
      description: checked ? name : `${name}. GitHub couldn't be checked right now; the panel retries on its own.`,
    });
  }

  /** Off to GitHub: to the person's account, or straight to choosing which repositories the app can open. */
  async function goToGithub(step?: "install") {
    if (opening) return;
    setOpening(true);
    setNotice("");
    const result = await changeGithub<{ url: string }>(`${endpoint}/connect`, "POST", { step }, "Couldn't open GitHub. Try again.");
    if (result && "answer" in result) {
      window.location.assign(result.answer.url);
      return;
    }
    setOpening(false);
    setChoosing(false);
    if (result) setNotice(result.error);
  }

  async function remove() {
    setSaving(true);
    const result = await changeGithub(endpoint, "DELETE", {}, connected ? "Couldn't disconnect the repository." : "Couldn't unlink the repository.");
    setSaving(false);
    setConfirming(null);
    if (!result) return;
    if ("error" in result) {
      toast.error(result.error);
      return;
    }
    setLinked({ repo: null, connected: false });
    setSyncedAt(null);
    setSyncNote("");
    // The project's tasks have none of its pull requests and issues any more, and follow none.
    if (connected) router.refresh();
    toast.success(connected ? "Repository disconnected" : "Repository unlinked");
  }

  async function changeRule(name: keyof Rules) {
    if (savingRules[name]) return;
    const on = !rules[name];
    // Only this switch: another one may have been flipped since, which the answer can't know yet.
    const show = (value: boolean) => setRules((current) => ({ ...current, [name]: value }));
    const setSaving = (saving: boolean) => setSavingRules((current) => ({ ...current, [name]: saving }));
    setSaving(true);
    show(on);
    const result = await changeGithub<Rules>(endpoint, "PATCH", { [name]: on }, "Couldn't save the setting. Try again.");
    setSaving(false);
    if (result && "answer" in result) {
      show(result.answer[name]);
      // The tasks that followed issues are people's to change from now on, here and on their own pages.
      if (name === "syncIssues") router.refresh();
      return;
    }
    show(!on);
    if (result) toast.error(result.error);
  }

  function changeIssueSync() {
    // Those tasks never follow their issues again, so a slip of the hand asks first.
    if (rules.syncIssues && followers > 0) setConfirming("stop-issues");
    else void changeRule("syncIssues");
  }

  async function syncNow() {
    setSyncing(true);
    setSyncNote("");
    const result = await changeGithub<{ syncedAt: string | null; message: string; changed: boolean }>(`${endpoint}/sync`, "POST", {}, "Couldn't sync with GitHub. Try again.");
    setSyncing(false);
    if (!result) return;
    if ("error" in result) {
      setSyncNote(result.error);
      return;
    }
    const { answer } = result;
    setSyncNote(answer.message);
    // What it changed, or what a sync did since this page was drawn, shows on the project's tasks right away.
    if (answer.changed || later(syncedAt, answer.syncedAt) !== syncedAt) {
      router.refresh();
      notifyWorkspaceChanged();
    }
    setSyncedAt(later(syncedAt, answer.syncedAt));
  }

  if (!repo && !canLink && !canConnect) return null;

  const summary = data?.summary;
  const broken = needsGithubReconnect(data?.problem);
  const connectButton = (label: string, primary: boolean) => (
    <button type="button" onClick={() => void goToGithub()} disabled={opening} className={primary ? uiPrimaryButtonClass : uiButtonClass}>
      {opening ? "Opening GitHub..." : label}
    </button>
  );
  const noticeText = notice ? (
    <p role="alert" className="text-sm">
      {notice}
    </p>
  ) : null;

  return (
    <section ref={section} className="mt-8" aria-labelledby="github-heading">
      <h2 id="github-heading" className="mb-4 text-2xl font-semibold">
        GitHub
      </h2>
      <div className={uiCardClass}>
        {!repo ? (
          <div className="grid grid-cols-1 gap-6">
            {canConnect ? (
              <div className="grid justify-items-start gap-3">
                <p className="text-sm text-muted">
                  Connect a repository, private or public, to show its open pull requests, issues and failing checks here, have pull requests move the tasks they name, and turn new issues into tasks.
                </p>
                {connectButton("Connect GitHub", true)}
                {noticeText}
              </div>
            ) : null}
            {canLink ? (
              <form onSubmit={link} className="grid gap-3">
                <p className="text-sm text-muted">
                  {canConnect ? "Or link a public repository by its address." : "Link a public repository to show its open pull requests and issues here."}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <label className="sr-only" htmlFor="github-repo">
                    Repository
                  </label>
                  <input
                    id="github-repo"
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    placeholder="owner/name or https://github.com/owner/name"
                    className={fieldClass}
                  />
                  <button type="submit" disabled={saving || !input.trim()} className={cn(canConnect ? uiButtonClass : uiPrimaryButtonClass, "shrink-0")}>
                    {saving ? "Linking..." : "Link repository"}
                  </button>
                </div>
                {error ? (
                  <p role="alert" className="text-sm text-danger">
                    {error}
                  </p>
                ) : null}
              </form>
            ) : null}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <a
                    href={summary?.url ?? githubRepoUrl(repo)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-w-0 items-center gap-1.5 text-lg font-semibold wrap-anywhere hover:text-accent hover:underline"
                  >
                    {summary?.repo ?? repo}
                    <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" />
                    <span className="sr-only">(opens GitHub in a new tab)</span>
                  </a>
                  {summary?.private ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-sunken px-2 py-0.5 text-2xs font-semibold">
                      <Lock aria-hidden="true" className="h-3 w-3" />
                      Private
                    </span>
                  ) : null}
                </div>
                {summary?.description ? <p className="mt-1 text-sm text-muted">{summary.description}</p> : null}
                {summary ? (
                  <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                    {/* A private repository's stars and forks say nothing. */}
                    {summary.private ? null : (
                      <>
                        <span className="inline-flex items-center gap-1">
                          <Star aria-hidden="true" className="h-3.5 w-3.5" />
                          {summary.stars} {summary.stars === 1 ? "star" : "stars"}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <GitFork aria-hidden="true" className="h-3.5 w-3.5" />
                          {summary.forks} {summary.forks === 1 ? "fork" : "forks"}
                        </span>
                      </>
                    )}
                    <span>{summary.openItems} open issues and pull requests</span>
                    {summary.archived ? <span>Archived</span> : null}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                {canConnect && broken ? connectButton("Reconnect", true) : null}
                {canConnect && !connected ? connectButton("Connect GitHub", false) : null}
                {connected && canConnect ? (
                  <button type="button" onClick={() => setConfirming("disconnect")} disabled={saving} className={uiButtonClass}>
                    Disconnect
                  </button>
                ) : null}
                {!connected && canLink ? (
                  <button type="button" onClick={() => void remove()} disabled={saving} className={uiButtonClass}>
                    Unlink
                  </button>
                ) : null}
              </div>
            </div>
            {noticeText ? <div className="mt-4">{noticeText}</div> : null}
            {/* Someone here can connect another repository, whose checks come with the page's next answer. */}
            {connected && repo === initialRepo ? <GithubFailingChecks endpoint={endpoint} repo={repo} checks={failingChecks} /> : null}
            {!data ? (
              <p className="mt-4 text-sm text-muted" role="status">
                Loading from GitHub...
              </p>
            ) : summary ? (
              <div className="mt-4 grid gap-6 md:grid-cols-2">
                <ItemList title="Open pull requests" icon={GitPullRequest} items={summary.pulls} empty="No open pull requests." />
                <ItemList title="Open issues" icon={CircleDot} items={summary.issues} empty="No open issues." />
              </div>
            ) : (
              <p className="mt-4 text-sm text-muted" role="status">
                {data.message}
                {broken && !canConnect ? " The project's owner or an admin can reconnect it." : ""}
              </p>
            )}
            {connected ? (
              <div className="mt-5 border-t border-line">
                <ul aria-label="What GitHub does to tasks">
                  <RuleSwitch
                    name="Sync new issues"
                    effect="Adds each issue opened from now on as a task that follows it."
                    help={
                      <HelpTip label="About Sync new issues">
                        <p>
                          When this is on, each new issue opened in <span className="font-medium wrap-anywhere">{summary?.repo ?? repo}</span> becomes a task in this project, and its title,
                          description, status, labels and assignee keep following GitHub. AI Multi checks GitHub when someone opens this project or clicks Sync now, so a change made on GitHub
                          shows up on the next visit.
                        </p>
                        <p>Issues that already exist aren&rsquo;t added; use Import issues for those. Turning sync off keeps the tasks and stops updating them.</p>
                      </HelpTip>
                    }
                    on={rules.syncIssues}
                    onChange={canConnect ? changeIssueSync : null}
                  />
                  <RuleSwitch
                    name="Pull request opened"
                    effect="Moves the task it names from To do to In progress."
                    on={rules.startOnOpen}
                    onChange={canConnect ? () => void changeRule("startOnOpen") : null}
                  />
                  <RuleSwitch
                    name="Pull request merged"
                    effect="Moves the task to Done when the pull request says “Fixes AM-142”, with the task's own number."
                    on={rules.finishOnMerge}
                    onChange={canConnect ? () => void changeRule("finishOnMerge") : null}
                  />
                </ul>
                <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
                  <div className="min-w-0 text-xs text-muted">
                    <p>{syncedAt ? `Last synced ${dayAndTime(syncedAt, timeZone, todayKey)}` : "Not synced yet"}</p>
                    <p role="status">{syncNote}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => void syncNow()} disabled={syncing} className={cn(uiButtonClass, "px-3 py-1.5")}>
                      <RefreshCw aria-hidden="true" className={cn("h-4 w-4 text-muted", syncing && "animate-spin motion-reduce:animate-none")} />
                      {syncing ? "Syncing..." : "Sync now"}
                    </button>
                    {canConnect ? <GithubImport endpoint={endpoint} repo={summary?.repo ?? repo} syncIssues={rules.syncIssues} unfinished={unfinishedImport} /> : null}
                  </div>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {canConnect ? (
        <>
          <GithubRepositoryPicker
            open={choosing}
            onOpenChange={setChoosing}
            endpoint={endpoint}
            projectName={projectName}
            current={repo}
            opening={opening}
            onGoToGithub={(step) => void goToGithub(step)}
            onConnected={(name) => {
              setChoosing(false);
              setLinked({ repo: name, connected: true });
              if (name !== repo) setSyncedAt(null);
              // Another repository starts with "Sync new issues" off.
              router.refresh();
              toast.success("Repository connected", { description: name });
            }}
          />
          <ConfirmDialog
            open={confirming === "disconnect"}
            kind="confirm"
            title={`Disconnect ${repo}?`}
            message={`Its pull requests and issues stop showing in this project and on its tasks.${followers > 0 ? " Tasks that follow its issues stay, and stop following them." : ""} Nothing changes on GitHub, where AI Multi stays installed.`}
            confirmLabel="Disconnect"
            loading={saving}
            onConfirm={() => void remove()}
            onCancel={() => setConfirming(null)}
          />
          <ConfirmDialog
            open={confirming === "stop-issues"}
            kind="confirm"
            title="Stop syncing new issues?"
            message={`${followers === 1 ? "The task that follows an issue stays, and people can change it here. It stops" : `The ${followers} tasks that follow issues stay, and people can change them here. They stop`} following GitHub for good, also if you turn this on again.`}
            confirmLabel="Stop syncing"
            onConfirm={() => {
              setConfirming(null);
              void changeRule("syncIssues");
            }}
            onCancel={() => setConfirming(null)}
          />
        </>
      ) : null}
    </section>
  );
}
