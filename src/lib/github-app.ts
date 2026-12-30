// The "AI Multi" GitHub App (#487): its settings, the JWT it signs, the installation tokens it gets in exchange, and the
// two trips to GitHub that connect a repository. fetch, the clock and the wait are passed in, so unit tests use a fake
// GitHub (github-app.test.ts); src/lib/github-connect.ts makes what the server uses. Logs name the step, GitHub's status
// and its name for the error, never a token, a code or the key.
import { createPrivateKey, sign } from "node:crypto";
import { readCheckRun, readWorkflowNames, type CheckRun } from "@/lib/github-checks-core";
import { MAX_GITHUB_CHOICES, type GithubRepositoryChoice } from "@/lib/github-connect-core";
import {
  GITHUB_API_HEADERS,
  githubRepoPath,
  LATEST_ISSUES,
  LATEST_PULLS,
  summarizeGithubRepo,
  type GithubProblem,
  type GithubSummary,
} from "@/lib/github-core";
import type { IssueCounts, IssueScope } from "@/lib/github-import-core";
import { issueLabelName } from "@/lib/github-issues-core";
import type { GithubSendProblem, IssueDraft } from "@/lib/github-send-core";
import { readGithubRecord, type GithubItemKind, type GithubRecord } from "@/lib/github-sync-core";
import { pkceChallenge } from "@/lib/google-auth-core";
import { IMPORT_PAGE_SIZE } from "@/lib/import/core";
import { labelNameKey } from "@/lib/labels";

/** Vercel functions have short time limits, and someone is waiting: give up on a slow answer. */
const TIMEOUT_MS = 8_000;
/** GitHub gives up on a request after 10 seconds and says so. A new issue waits for that, or nobody would know whether it's there. */
const WRITE_TIMEOUT_MS = 12_000;
/** Someone waits while a person's token is revoked, and nothing depends on it. */
const REVOKE_TIMEOUT_MS = 3_000;

export type GithubAppSettings = {
  appId: string;
  /** The last part of the App's address on GitHub, github.com/apps/<slug>. */
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
  /** GitHub's REST API, without a slash at the end. */
  apiUrl: string;
  /** GitHub's website, where people install the App and confirm their account. */
  webUrl: string;
};

/**
 * The App from its five settings, or null unless all are set: then projects only link public repositories by name. The
 * key can hold real line breaks or `\n`. GITHUB_API_URL points the tests at a local stand-in for the API and the website.
 */
export function githubAppSettings(env: Record<string, string | undefined>): GithubAppSettings | null {
  const appId = env.GITHUB_APP_ID?.trim();
  const slug = env.GITHUB_APP_SLUG?.trim();
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim();
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim().replace(/\\n/g, "\n");
  if (!appId || !slug || !clientId || !clientSecret || !privateKey) return null;
  const apiUrl = (env.GITHUB_API_URL?.trim() || "https://api.github.com").replace(/\/+$/, "");
  const webUrl = apiUrl === "https://api.github.com" ? "https://github.com" : apiUrl;
  return { appId, slug, clientId, clientSecret, privateKey, apiUrl, webUrl };
}

/**
 * The App's proof of who it is (RS256), which GitHub takes in exchange for an installation token. GitHub accepts ten
 * minutes at most; this one starts a minute ago and lasts nine more, so it works with a clock a little off either way.
 */
export function githubAppJwt(settings: Pick<GithubAppSettings, "appId" | "privateKey">, now: number) {
  const seconds = Math.floor(now / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: seconds - 60, exp: seconds + 9 * 60, iss: settings.appId })}`;
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), createPrivateKey(settings.privateKey)).toString("base64url")}`;
}

/**
 * GitHub says 403 for its limits and for refusals; only a limit comes with one of these headers. The one on how fast an app
 * may write can come without either, and says what it is in words.
 */
async function isRateLimited(response: Response) {
  if (response.status !== 403) return response.status === 429;
  if (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")) return true;
  const said = (await response.clone().json().catch(() => null)) as { message?: unknown } | null;
  return typeof said?.message === "string" && /rate limit/i.test(said.message);
}

function logFailure(step: string, status: number, error?: string) {
  console.error("github_app_request_failed", { step, status, ...(error && { error }) });
}

// ---- A connected repository, as the App -----------------------------------------------------------------------------

/** What a project keeps of its connected repository. */
export type GithubConnection = { installationId: string; repositoryId: string };

/** The repository as GitHub has it today: its name may have changed since it was connected, and so may its default branch. */
export type ConnectedRepository = Record<string, unknown> & { full_name: string; default_branch: string | null };

/** A token is used until a minute before GitHub says it expires. */
const TOKEN_MARGIN_MS = 60_000;
/** For a few seconds, some of GitHub's servers can still refuse a token it just gave. */
const NEW_TOKEN_MS = 5_000;
/**
 * What a token may do. `read` is all that a project's panel and the sync of its tasks need. Failing checks (#491) take a token
 * of their own, because GitHub gives none at all when the App may not do one of the things it asks for: then only they stay
 * away. So does sending a task as an issue (#490), the only thing that writes.
 */
const TOKEN_PERMISSIONS = {
  read: { metadata: "read", issues: "read", pull_requests: "read" },
  runs: { metadata: "read", actions: "read" },
  write: { metadata: "read", issues: "write" },
};
type Access = keyof typeof TOKEN_PERMISSIONS;

/** How many pull requests or issues a page of `changes` holds: enough that one request is usually all a sync makes. */
const CHANGES_PER_PAGE = 30;

/**
 * How many runs of the default branch a sync reads: all that GitHub gives at once. One request is all it makes, and a workflow that
 * runs every hour would soon push the others' last runs out of a shorter list.
 */
const RUNS_READ = 100;

/** How many of a repository's labels are looked through for a task's: 100 on each page. */
const LABEL_PAGES = 10;

/** Whether one of GitHub's issues is a pull request, which it says on those alone. */
const isPullRequest = (issue: unknown) => Boolean((issue as { pull_request?: unknown } | null)?.pull_request);

/**
 * What asks for the page after this one, out of the address GitHub gives for it, or null on the last page: a cursor, which
 * holds on to its place while issues come and go, with a page number. Nothing else of the address counts, so an answer can't
 * send the token elsewhere.
 */
function nextPage(link: string | null) {
  const [, address] = /<([^<>]*)>\s*;\s*rel="next"/.exec(link ?? "") ?? [];
  if (!address || !URL.canParse(address)) return null;
  const given = new URL(address).searchParams;
  return new URLSearchParams(["after", "page"].flatMap((name) => (given.has(name) ? [[name, given.get(name)!]] : []))).toString() || null;
}

type Token = { value: string; mintedAt: number; expiresAt: number };
type Answer<T> = T | { problem: GithubProblem };
/** GitHub's answer to a request, its `data` only from a good one. `unsure` on a problem: the request went out, and nobody knows what became of it. */
type Reply = { status: number; headers: Headers; data: unknown } | { problem: GithubProblem; unsure?: boolean };
type InstallationOptions = { fetch?: typeof globalThis.fetch; now?: () => number; wait?: (ms: number) => Promise<unknown> };

/**
 * Why GitHub gave no token: the App was uninstalled (404) or suspended (403), or no longer includes the repository or may not
 * do what the token is for (422).
 */
async function tokenProblem(response: Response, access: Access): Promise<GithubProblem> {
  if (response.status === 404) return "uninstalled";
  if (response.status === 422) {
    // The panel says when it can't open the repository, but nothing on the page says that the runs are missing.
    if (access === "runs") logFailure("installation-runs-token", response.status);
    return "not-included";
  }
  if (await isRateLimited(response)) return "rate-limited";
  if (response.status === 403) return "suspended";
  logFailure("installation-token", response.status);
  return "unavailable";
}

/**
 * Reads connected repositories, and opens issues in them, with installation tokens. Each token opens one repository, for
 * reading only unless an issue is to be opened, and lives in this object's memory until GitHub's hour is up: never in the
 * database, a cache or an answer to the browser.
 */
export function githubInstallations(
  settings: GithubAppSettings,
  { fetch = globalThis.fetch, now = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: InstallationOptions = {},
) {
  const tokens = new Map<string, Token>();
  // Requests that start at once share one request for a token.
  const minting = new Map<string, Promise<Answer<Token>>>();

  async function mint({ installationId, repositoryId }: GithubConnection, access: Access): Promise<Answer<Token>> {
    const response = await fetch(`${settings.apiUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`, {
      method: "POST",
      headers: { ...GITHUB_API_HEADERS, Authorization: `Bearer ${githubAppJwt(settings, now())}`, "Content-Type": "application/json" },
      body: JSON.stringify({ repository_ids: [Number(repositoryId)], permissions: TOKEN_PERMISSIONS[access] }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { problem: await tokenProblem(response, access) };
    const body = (await response.json()) as { token?: unknown; expires_at?: unknown };
    const expiresAt = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
    if (typeof body.token !== "string" || !body.token || Number.isNaN(expiresAt)) {
      logFailure("installation-token", response.status);
      return { problem: "unavailable" };
    }
    return { value: body.token, mintedAt: now(), expiresAt };
  }

  function tokenFor(connection: GithubConnection, access: Access): Promise<Answer<Token>> {
    const key = `${connection.installationId}/${connection.repositoryId}/${access}`;
    for (const [other, token] of tokens) if (token.expiresAt - TOKEN_MARGIN_MS <= now()) tokens.delete(other);
    const kept = tokens.get(key);
    if (kept) return Promise.resolve(kept);
    const asking =
      minting.get(key) ??
      mint(connection, access)
        .then((minted) => {
          if ("value" in minted) tokens.set(key, minted);
          return minted;
        })
        .finally(() => minting.delete(key));
    minting.set(key, asking);
    return asking;
  }

  /**
   * Makes a request with a token of the repository. GitHub stops taking a token when the App is uninstalled or suspended:
   * asking for a new one says which, so a refused token is replaced, after a second try when it's new. A refused request did
   * nothing, so that's as safe for one that writes. One without an answer is never made again.
   */
  async function ask(connection: GithubConnection, access: Access, path: string, { headers, ...init }: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
    let waited = false;
    let sent = false;
    try {
      for (let tries = 1; ; tries += 1) {
        sent = false;
        const token = await tokenFor(connection, access);
        if ("problem" in token) return token;
        sent = true;
        const response = await fetch(`${settings.apiUrl}${path}`, {
          ...init,
          headers: { ...GITHUB_API_HEADERS, ...headers, Authorization: `Bearer ${token.value}` },
          // Private data: it must not reach the data cache that public repositories use.
          cache: "no-store",
          signal: AbortSignal.timeout(init.method ? WRITE_TIMEOUT_MS : TIMEOUT_MS),
        });
        if (await isRateLimited(response)) return { problem: "rate-limited" };
        if ((response.status !== 401 && response.status !== 403) || tries === 3) {
          return { status: response.status, headers: response.headers, data: response.ok ? await response.json() : undefined };
        }
        if (!waited && now() - token.mintedAt < NEW_TOKEN_MS) {
          waited = true;
          await wait(1_000);
        } else {
          for (const [key, kept] of tokens) if (kept === token) tokens.delete(key);
        }
      }
    } catch (error) {
      console.error("github_app_request_failed", { step: `installation-${access}`, error: error instanceof Error ? error.name : "UnknownError" });
      return { problem: "unavailable", unsure: sent };
    }
  }

  /**
   * GETs `path`. `etag` is what GitHub gave with this answer last time. While nothing in it changed, GitHub says only that,
   * which doesn't count toward its limits, and `data` is null. GitHub ties it to the token too: with a new one, all of it
   * comes again. `next` is what asks for the page after this one (`nextPage`).
   */
  async function get(
    connection: GithubConnection,
    path: string,
    { etag = null, access = "read" }: { etag?: string | null; access?: Access } = {},
  ): Promise<Answer<{ data: unknown; etag: string | null; next: string | null }>> {
    const reply = await ask(connection, access, path, etag ? { headers: { "If-None-Match": etag } } : {});
    if ("problem" in reply) return { problem: reply.problem };
    const { status, headers, data } = reply;
    if (etag && status === 304) return { data: null, etag, next: null };
    if (data !== undefined) return { data, etag: headers.get("etag"), next: nextPage(headers.get("link")) };
    // The repository has its issues turned off, so there are none, or this one was deleted.
    if (status === 410) return { data: [], etag: null, next: null };
    if (status !== 404) logFailure(`installation-${access}`, status);
    return { problem: status === 404 ? "not-included" : "unavailable" };
  }

  /**
   * The address of a repository by its ID, which stays the same when it's renamed. GitHub's reference leaves this one
   * out, but it's where GitHub redirects every request for a repository's old name.
   */
  const repositoryPath = ({ repositoryId }: GithubConnection) => `/repositories/${encodeURIComponent(repositoryId)}`;

  /** The connected repository itself. */
  async function repository(connection: GithubConnection): Promise<Answer<{ repository: ConnectedRepository }>> {
    const answer = await get(connection, repositoryPath(connection));
    if ("problem" in answer) return answer;
    const found = answer.data as Record<string, unknown> | null;
    if (String(found?.id) !== connection.repositoryId || typeof found?.full_name !== "string") return { problem: "not-included" };
    return { repository: { ...found, full_name: found.full_name, default_branch: typeof found.default_branch === "string" ? found.default_branch : null } };
  }

  /** The repository's description, counts and latest open pull requests and issues, as src/lib/github.ts reads public ones, with its default branch. */
  async function summary(connection: GithubConnection): Promise<Answer<{ summary: GithubSummary; defaultBranch: string | null }>> {
    const found = await repository(connection);
    if ("problem" in found) return found;
    const name = found.repository.full_name;
    const [pulls, issues] = await Promise.all([
      get(connection, `/repos/${githubRepoPath(name)}${LATEST_PULLS}`),
      get(connection, `/repos/${githubRepoPath(name)}${LATEST_ISSUES}`),
    ]);
    const list = (answer: typeof pulls) => ("data" in answer && Array.isArray(answer.data) ? answer.data : []);
    return { summary: summarizeGithubRepo(name, found.repository, list(pulls), list(issues)), defaultBranch: found.repository.default_branch };
  }

  const itemsPath = (connection: GithubConnection, kind: GithubItemKind) => `${repositoryPath(connection)}/${kind === "ISSUE" ? "issues" : "pulls"}`;

  /**
   * The repository's pull requests or issues (#283), the last changed first, a page at a time until one changed before
   * `since`, or for `pages` pages; `complete` says whether nothing newer than `since` was left out. `etag` is what GitHub
   * gave with them last time: while nothing changed since, one empty answer is all there is, and `records` is null.
   */
  async function changes(
    connection: GithubConnection,
    kind: GithubItemKind,
    { repo, etag, since, pages }: { repo: string; etag: string | null; since: Date | null; pages: number },
  ): Promise<Answer<{ records: GithubRecord[] | null; etag: string | null; complete: boolean }>> {
    const records: GithubRecord[] = [];
    let latest: string | null = null;
    for (let page = 1; ; page += 1) {
      const query = `state=all&sort=updated&direction=desc&per_page=${CHANGES_PER_PAGE}&page=${page}`;
      const answer = await get(connection, `${itemsPath(connection, kind)}?${query}`, { etag: page === 1 ? etag : null });
      if ("problem" in answer) return answer;
      if (answer.data === null) return { records: null, etag, complete: true };
      if (page === 1) latest = answer.etag;
      const items: unknown[] = Array.isArray(answer.data) ? answer.data : [];
      let oldest: Date | null = null;
      for (const item of items) {
        const record = readGithubRecord(item, kind, repo);
        if (!record) continue;
        oldest = record.updatedAt;
        // GitHub lists pull requests among the issues too. They come with their own list.
        if (kind === "PULL_REQUEST" || !isPullRequest(item)) records.push(record);
      }
      if (items.length < CHANGES_PER_PAGE || (since && oldest && oldest < since)) return { records, etag: latest, complete: true };
      if (page >= pages) return { records, etag: latest, complete: false };
    }
  }

  /** One pull request or issue, by its number. */
  async function item(connection: GithubConnection, kind: GithubItemKind, number: number, repo: string): Promise<Answer<{ record: GithubRecord }>> {
    const answer = await get(connection, `${itemsPath(connection, kind)}/${number}`);
    if ("problem" in answer) return answer;
    // GitHub counts pull requests as issues, so an issue's address can be one's.
    if (kind === "ISSUE" && isPullRequest(answer.data)) return item(connection, "PULL_REQUEST", number, repo);
    const record = readGithubRecord(answer.data, kind, repo);
    return record ? { record } : { problem: "unavailable" };
  }

  /**
   * The runs that say which workflows pass on the default branch (#491), out of its last ones that ended. `branch` is its name,
   * or null when nobody has asked for it yet. `etag` is what GitHub gave with them last time: while none ended since, `runs` is
   * null.
   */
  async function checkRuns(
    connection: GithubConnection,
    { branch, etag }: { branch: string | null; etag: string | null },
  ): Promise<Answer<{ runs: CheckRun[] | null; etag: string | null; branch: string }>> {
    if (branch === null) {
      const found = await repository(connection);
      if ("problem" in found) return found;
      branch = found.repository.default_branch;
      if (branch === null) return { problem: "unavailable" };
    }
    const query = new URLSearchParams({ branch, status: "completed", exclude_pull_requests: "true", per_page: String(RUNS_READ) });
    const answer = await get(connection, `${repositoryPath(connection)}/actions/runs?${query}`, { etag, access: "runs" });
    if ("problem" in answer) return answer;
    if (answer.data === null) return { runs: null, etag, branch };
    const runs = (answer.data as { workflow_runs?: unknown }).workflow_runs;
    return { runs: (Array.isArray(runs) ? runs : []).flatMap((run: unknown) => readCheckRun(run) ?? []), etag: answer.etag, branch };
  }

  /** The names of the repository's workflows, by their IDs. Without GitHub's answer there are none. */
  async function workflowNames(connection: GithubConnection): Promise<Map<string, string>> {
    const answer = await get(connection, `${repositoryPath(connection)}/actions/workflows?per_page=100`, { access: "runs" });
    return readWorkflowNames("data" in answer ? (answer.data as { workflows?: unknown } | null)?.workflows : []);
  }

  /** How many open and closed issues the repository has (#489), as GitHub's search counts them, which leaves out its pull requests. */
  async function issueCounts(connection: GithubConnection): Promise<Answer<IssueCounts>> {
    // The search takes a repository by its name, which can have changed since it was connected.
    const found = await repository(connection);
    if ("problem" in found) return found;
    const count = async (state: "open" | "closed"): Promise<Answer<{ count: number }>> => {
      const query = new URLSearchParams({ q: `repo:${found.repository.full_name} is:issue state:${state}`, per_page: "1" });
      const answer = await get(connection, `/search/issues?${query}`);
      if ("problem" in answer) return answer;
      const total = (answer.data as { total_count?: unknown } | null)?.total_count;
      return typeof total === "number" ? { count: total } : { problem: "unavailable" };
    };
    const [open, closed] = await Promise.all([count("open"), count("closed")]);
    if ("problem" in open) return open;
    return "problem" in closed ? closed : { open: open.count, closed: closed.count };
  }

  /**
   * One page of the repository's issues (#489), the oldest first: the first one, or the one that starts where the page before
   * it said (`next`). `unreadable` has the numbers of those that can't be read, or null for one without. GitHub lists pull
   * requests among them, which are left out, so a page can hold fewer issues than it could, or none.
   */
  async function issuePage(
    connection: GithubConnection,
    { repo, scope, position }: { repo: string; scope: IssueScope; position: string | null },
  ): Promise<Answer<{ records: GithubRecord[]; unreadable: (number | null)[]; next: string | null }>> {
    const answer = await get(connection, `${itemsPath(connection, "ISSUE")}?state=${scope}&sort=created&direction=asc&per_page=${IMPORT_PAGE_SIZE}${position ? `&${position}` : ""}`);
    if ("problem" in answer) return answer;
    const records: GithubRecord[] = [];
    const unreadable: (number | null)[] = [];
    for (const issue of Array.isArray(answer.data) ? (answer.data as unknown[]) : []) {
      if (isPullRequest(issue)) continue;
      const record = readGithubRecord(issue, "ISSUE", repo);
      if (record?.issue) records.push(record);
      else unreadable.push(typeof (issue as { number?: unknown } | null)?.number === "number" ? (issue as { number: number }).number : null);
    }
    return { records, unreadable, next: answer.next };
  }

  /**
   * The repository's labels that go by one of `names` (#490), as GitHub writes them. GitHub makes the ones a new issue names
   * and it doesn't have, so only these go on one. Read with the token that then opens the issue.
   */
  async function issueLabels(connection: GithubConnection, names: readonly string[]): Promise<Answer<{ labels: string[] }>> {
    const wanted = new Set(names.map(labelNameKey));
    const labels: string[] = [];
    let position: string | null = null;
    for (let page = 1; page <= LABEL_PAGES && wanted.size > 0; page += 1) {
      const answer = await get(connection, `${repositoryPath(connection)}/labels?per_page=100${position ? `&${position}` : ""}`, { access: "write" });
      if ("problem" in answer) return answer;
      for (const label of Array.isArray(answer.data) ? (answer.data as { name?: unknown }[]) : []) {
        // A label that came from there can be shorter here.
        if (typeof label?.name === "string" && wanted.delete(labelNameKey(issueLabelName(label.name)))) labels.push(label.name);
      }
      position = answer.next;
      if (!position) break;
    }
    return { labels };
  }

  /**
   * Opens an issue (#490) and gives it back as GitHub has it. When nobody knows whether it did, that's the problem
   * (`unconfirmed`), and trying again is for a person who looked.
   */
  async function openIssue(connection: GithubConnection, draft: IssueDraft, repo: string): Promise<{ record: GithubRecord } | { problem: GithubSendProblem }> {
    const reply = await ask(connection, "write", `${repositoryPath(connection)}/issues`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    if ("problem" in reply) return { problem: reply.unsure ? "unconfirmed" : reply.problem };
    const { status, data } = reply;
    if (data !== undefined) {
      const record = readGithubRecord(data, "ISSUE", repo);
      return record ? { record } : { problem: "unconfirmed" };
    }
    // Someone who can't have the issue there, say because they left the repository, keeps all of it from being opened.
    if (status === 422 && draft.assignees.length > 0) return openIssue(connection, { ...draft, assignees: [] }, repo);
    if (status === 404) return { problem: "not-included" };
    if (status === 410) return { problem: "issues-off" };
    if (status === 403) return { problem: "refused" };
    logFailure("installation-write", status);
    return { problem: status >= 500 ? "unconfirmed" : status === 401 ? "unavailable" : "rejected" };
  }

  return { repository, summary, changes, item, checkRuns, workflowNames, issueCounts, issuePage, issueLabels, openIssue };
}

export type GithubInstallations = ReturnType<typeof githubInstallations>;

// ---- Connecting: the person's own GitHub account --------------------------------------------------------------------

/** Where the browser goes for someone to say which GitHub account is theirs. GitHub asks once, then sends them straight back. */
export function githubAccountUrl(
  settings: Pick<GithubAppSettings, "clientId" | "webUrl">,
  { redirectUri, state, codeVerifier }: { redirectUri: string; state: string; codeVerifier: string },
) {
  const params = new URLSearchParams({
    client_id: settings.clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: pkceChallenge(codeVerifier),
    code_challenge_method: "S256",
  });
  return `${settings.webUrl}/login/oauth/authorize?${params}`;
}

/** Where the browser goes to install the App, or to change the repositories an installation includes. */
export function githubInstallUrl(settings: Pick<GithubAppSettings, "slug" | "webUrl">, state: string) {
  return `${settings.webUrl}/apps/${encodeURIComponent(settings.slug)}/installations/new?${new URLSearchParams({ state })}`;
}

export type ConfirmedGithubAccount = {
  username: string;
  /** Whether the App is installed anywhere this account can reach. */
  installed: boolean;
  /** What both the App and this account can open, by name. */
  repositories: GithubRepositoryChoice[];
  /** GitHub has more than MAX_GITHUB_CHOICES of them. */
  truncated: boolean;
};

const PAGE_SIZE = 100;
type ApiInstallation = { id?: unknown; suspended_at?: unknown };
type ApiRepository = { id?: unknown; full_name?: unknown; private?: unknown };

/**
 * Why nobody was confirmed. All but the first are ways a trip can end (`GithubArrival`); that one, a code that was used
 * already or is over ten minutes old, is worth another trip, which gets a code of its own.
 */
export type GithubAccountProblem = "stale-code" | "unverified" | "settings" | "unavailable" | "failed";

/** GitHub's names for its reasons to give no token, and what they come down to. */
const TOKEN_ERRORS = new Map<string | undefined, GithubAccountProblem>([
  ["bad_verification_code", "stale-code"],
  ["unverified_user_email", "unverified"],
  ["incorrect_client_credentials", "settings"],
  ["redirect_uri_mismatch", "settings"],
]);

/** GitHub's name for an error, such as "bad_verification_code", or undefined when it's anything else, which the log doesn't take. */
export const githubErrorName = (error: unknown) => (typeof error === "string" && /^[a-z_]{1,60}$/.test(error) ? error : undefined);

class GithubError extends Error {
  constructor(
    readonly step: string,
    readonly status: number,
    /** GitHub's name for it, when it gives one. */
    readonly error?: string,
  ) {
    super(`GitHub answered ${status} to ${step}`);
    this.name = "GithubError";
  }
}

/**
 * Trades the code GitHub sent back for the person's token, and asks GitHub with it who they are and which repositories
 * both they and the App can open. GitHub's word is all that counts: the installation named in the address after installing
 * can be forged, so nothing reads it. The token never leaves this function.
 */
export async function confirmGithubAccount(
  settings: GithubAppSettings,
  { code, redirectUri, codeVerifier }: { code: string; redirectUri: string; codeVerifier: string },
  { fetch = globalThis.fetch }: { fetch?: typeof globalThis.fetch } = {},
): Promise<ConfirmedGithubAccount | { problem: GithubAccountProblem }> {
  let endless: string | null = null;
  try {
    const response = await fetch(`${settings.webUrl}/login/oauth/access_token`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": GITHUB_API_HEADERS["User-Agent"] },
      body: new URLSearchParams({
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown; error?: unknown } | null;
    // GitHub refuses a code with a 200 and an `error`, so only a token counts.
    if (typeof body?.access_token !== "string" || !body.access_token) {
      throw new GithubError("person-token", response.status, githubErrorName(body?.error));
    }
    // Revoking someone's last token also ends their authorization, so GitHub would ask for it again on every trip, and twice
    // on the first. A token that ends by itself, after eight hours, is only forgotten. They all do, unless the App's settings
    // on GitHub say otherwise.
    if (typeof body.expires_in !== "number") endless = body.access_token;
    return await readAccount(settings, body.access_token, fetch);
  } catch (error) {
    if (!(error instanceof GithubError)) {
      console.error("github_app_request_failed", { step: "person", error: error instanceof Error ? error.name : "UnknownError" });
      return { problem: "unavailable" };
    }
    logFailure(error.step, error.status, error.error);
    return { problem: TOKEN_ERRORS.get(error.error) ?? (error.status >= 500 ? "unavailable" : "failed") };
  } finally {
    if (endless) await revokePersonToken(settings, endless, fetch);
  }
}

async function readAccount(settings: GithubAppSettings, token: string, fetch: typeof globalThis.fetch): Promise<ConfirmedGithubAccount> {
  const get = async (path: string) => {
    const response = await fetch(`${settings.apiUrl}${path}`, {
      headers: { ...GITHUB_API_HEADERS, Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new GithubError("person-read", response.status);
    return (await response.json()) as Record<string, unknown>;
  };
  const items = <T>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);

  const [person, answer] = await Promise.all([get("/user"), get(`/user/installations?per_page=${PAGE_SIZE}`)]);
  if (typeof person.login !== "string" || !person.login) throw new GithubError("person-read", 200);
  const installations = items<ApiInstallation>(answer.installations).filter(({ id, suspended_at }) => typeof id === "number" && !suspended_at);

  let truncated = false;
  const lists = await Promise.all(
    installations.map(async ({ id }) => {
      const found: GithubRepositoryChoice[] = [];
      for (let read = 0; ; ) {
        const body = await get(`/user/installations/${id}/repositories?per_page=${PAGE_SIZE}&page=${read / PAGE_SIZE + 1}`).catch((error) => {
          // An organization can close its door, such as with its own single sign-on: the others' repositories still show.
          if (error instanceof GithubError && (error.status === 403 || error.status === 404)) return null;
          throw error;
        });
        for (const repository of items<ApiRepository>(body?.repositories)) {
          if (typeof repository.id !== "number" || typeof repository.full_name !== "string") continue;
          found.push({ id: String(repository.id), name: repository.full_name, private: repository.private === true, installationId: String(id) });
        }
        read += PAGE_SIZE;
        if (typeof body?.total_count !== "number" || body.total_count <= read) return found;
        if (read >= MAX_GITHUB_CHOICES) {
          truncated = true;
          return found;
        }
      }
    }),
  );
  const repositories = lists.flat().sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  return {
    username: person.login,
    installed: installations.length > 0,
    repositories: repositories.slice(0, MAX_GITHUB_CHOICES),
    truncated: truncated || repositories.length > MAX_GITHUB_CHOICES,
  };
}

/** Ends a person's token that wouldn't end by itself. */
async function revokePersonToken(settings: GithubAppSettings, token: string, fetch: typeof globalThis.fetch) {
  try {
    const response = await fetch(`${settings.apiUrl}/applications/${encodeURIComponent(settings.clientId)}/token`, {
      method: "DELETE",
      headers: {
        ...GITHUB_API_HEADERS,
        Authorization: `Basic ${Buffer.from(`${settings.clientId}:${settings.clientSecret}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ access_token: token }),
      cache: "no-store",
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    if (!response.ok) logFailure("person-token-revoke", response.status);
  } catch (error) {
    console.error("github_app_request_failed", { step: "person-token-revoke", error: error instanceof Error ? error.name : "UnknownError" });
  }
}
