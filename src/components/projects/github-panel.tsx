"use client";

import { ExternalLink, GitPullRequest, CircleDot, Lock, Star, GitFork } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { changeGithub } from "@/components/projects/github-change";
import { GithubRepositoryPicker } from "@/components/projects/github-repository-picker";
import { uiButtonClass, uiCardClass, uiPrimaryButtonClass } from "@/components/ui";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { describeGithubArrival, type GithubArrival } from "@/lib/github-connect-core";
import { githubRepoUrl, needsGithubReconnect, type GithubItem, type GithubProblem, type GithubSummary } from "@/lib/github-core";

type PanelData = { summary?: GithubSummary; problem?: GithubProblem; message?: string };
/** The project's repository, and whether it's connected through the AI Multi app or linked by its public address. */
type Linked = { repo: string | null; connected: boolean };

const sameLink = (a: Linked, b: Linked) => a.repo === b.repo && a.connected === b.connected;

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

/**
 * The project's GitHub repository with its open pull requests and issues, on the project page. The owner links a public
 * one by its address (SMART-12). With the AI Multi app set up, the owner and admins connect any repository they can open
 * on GitHub, private ones too, and disconnect it (#487). Everyone else in the project sees the repository, without buttons.
 */
export function GithubPanel({
  projectId,
  repo: initialRepo,
  connected: initialConnected,
  canLink,
  canConnect,
  arrival,
}: {
  projectId: string;
  repo: string | null;
  connected: boolean;
  /** The owner: links and unlinks a public repository. */
  canLink: boolean;
  /** The owner and admins, when the AI Multi app is set up here. */
  canConnect: boolean;
  /** How the trip to GitHub that just ended went. */
  arrival: GithubArrival | null;
}) {
  const endpoint = `/api/projects/${projectId}/github`;
  const initial = { repo: initialRepo, connected: initialConnected };
  const [linked, setLinked] = useState<Linked>(initial);
  // When someone else changes the repository, the page comes again with the new one (#496).
  const [seen, setSeen] = useState<Linked>(initial);
  if (!sameLink(seen, initial)) {
    setSeen(initial);
    if (!sameLink(linked, initial)) setLinked(initial);
  }
  const { repo, connected } = linked;
  const [loaded, setLoaded] = useState<{ of: Linked; data: PanelData } | null>(null);
  const data = loaded?.of === linked ? loaded.data : null;

  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(canConnect && arrival === "choose");
  const [opening, setOpening] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState(canConnect ? describeGithubArrival(arrival) : "");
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
      } catch (loadError) {
        if (controller.signal.aborted) return;
        setLoaded({ of: linked, data: { message: loadError instanceof Error ? loadError.message : "Couldn't load the repository." } });
      }
    })();
    return () => controller.abort();
  }, [endpoint, linked]);

  // Back from GitHub: the panel is far down the page, and the address shouldn't say so again on a reload.
  useEffect(() => {
    if (!arrival) return;
    section.current?.scrollIntoView({ block: "center" });
    const url = new URL(window.location.href);
    url.searchParams.delete("github");
    window.history.replaceState(null, "", url);
  }, [arrival]);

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
    setConfirming(false);
    if (!result) return;
    if ("error" in result) {
      toast.error(result.error);
      return;
    }
    setLinked({ repo: null, connected: false });
    toast.success(connected ? "Repository disconnected" : "Repository unlinked");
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
                <p className="text-sm text-muted">Connect a repository, private or public, to show its open pull requests and issues here.</p>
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
                  <button type="button" onClick={() => setConfirming(true)} disabled={saving} className={uiButtonClass}>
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
          </>
        )}
      </div>

      {canConnect ? (
        <>
          <GithubRepositoryPicker
            open={choosing}
            onOpenChange={setChoosing}
            endpoint={endpoint}
            current={repo}
            opening={opening}
            onGoToGithub={(step) => void goToGithub(step)}
            onConnected={(name) => {
              setChoosing(false);
              setLinked({ repo: name, connected: true });
              toast.success("Repository connected", { description: name });
            }}
          />
          <ConfirmDialog
            open={confirming}
            kind="confirm"
            title={`Disconnect ${repo}?`}
            message="Its pull requests and issues stop showing in this project. Nothing changes on GitHub, where AI Multi stays installed."
            confirmLabel="Disconnect"
            loading={saving}
            onConfirm={() => void remove()}
            onCancel={() => setConfirming(false)}
          />
        </>
      ) : null}
    </section>
  );
}
