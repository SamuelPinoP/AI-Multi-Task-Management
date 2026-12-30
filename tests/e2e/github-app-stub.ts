import type { BrowserContext } from "@playwright/test";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import { E2E_GITHUB_APP } from "../../scripts/e2e-github-app.mjs";

/**
 * GitHub's side of the AI Multi app (#487), on the port tests/e2e/github-stub.ts listens on: the pages a person clicks
 * through, and the API as the person and as the app. It checks what GitHub checks: the app's signature, client and
 * secret, the callback address, PKCE, and that a token opens only what it was given for.
 *
 * `loginToGithub` gives a browser its own GitHub account, so tests running at once don't meet. The account says how it
 * went: what each token was asked for, whether the person's was given back, what the app asked about (#283), and the issues
 * it opened (#490). Its repositories' workflows run when a test says so (#491).
 */
type Item = {
  number: number;
  title: string;
  body: string;
  /** A pull request's branch. */
  branch: string;
  author: string;
  labels: string[];
  assignees: string[];
  draft: boolean;
  state: "open" | "closed";
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  merged_at: string | null;
};
/** What a test opens or changes: a pull request or an issue of its own, or with `number`, one that's there. */
type ItemChange = Partial<Pick<Item, "number" | "title" | "body" | "branch" | "author" | "labels" | "assignees" | "draft" | "created_at">> & { close?: boolean; merge?: boolean; reopen?: boolean };
/** One run of a workflow (#491). */
type Run = {
  id: number;
  workflow: { id: number; name: string };
  run_number: number;
  /** What GitHub calls the run: its workflow's name, unless it has one of its own. */
  name: string;
  event: string;
  /** Null while it runs. */
  conclusion: string | null;
  branch: string;
  sha: string;
  /** The commit's message. */
  message: string;
  updated_at: string;
};
/** A new run of a workflow, or with `run_number`, one that's there, which runs again. */
type RunChange = { workflow: string } & Partial<Pick<Run, "run_number" | "name" | "event" | "conclusion" | "branch" | "message">>;
/** Its labels, the people an issue can be assigned to, and its workflows' runs, the first one first. */
type Repository = {
  id: number;
  name: string;
  private: boolean;
  defaultBranch: string;
  pulls: Item[];
  issues: Item[];
  labels: string[];
  assignable: string[];
  runs: Run[];
};
/**
 * Why GitHub opens no issue for the app: they're turned off, the repository is archived, the app is writing too fast, or its
 * answer gets lost, though the issue is there.
 */
type IssueRefusal = "off" | "archived" | "limit" | "lost";
/** "runs": GitHub fails to say how the workflows went. */
type Refusal = IssueRefusal | "runs";
type Account = {
  login: string;
  /** Clicked Authorize; GitHub doesn't ask again while the app has a token of theirs. */
  authorized: boolean;
  /** An organization's member, who can only ask its owners to install an app. */
  needsApproval: boolean;
  repositories: Repository[];
  installation: { id: number; repositories: number[]; suspended: boolean } | null;
  /** The person's tokens that still work. */
  personTokens: string[];
  /** How often GitHub showed the page with Authorize on it. */
  timesAsked: number;
  /** How often the app tried one of the person's codes, which each work once. */
  codesTried: number;
  /** What each installation token was asked for. */
  installationTokens: { repository_ids: number[]; permissions: Record<string, string> }[];
  /** What the app asked for with those tokens, and the answers' statuses. */
  requests: { path: string; status: number }[];
  refusal: Refusal | null;
};
type AccountOptions = {
  repositories: { name: string; private?: boolean; pulls?: string[]; issues?: string[]; labels?: string[]; assignable?: string[] }[];
  /** Repositories the app can open already, by name. */
  installed?: string[];
  authorized?: boolean;
  needsApproval?: boolean;
};
type Grant = { login: string; redirectUri: string; challenge: string; used: boolean };

const root = process.cwd();
const manifest = JSON.parse(readFileSync(path.join(root, "scripts/github-app/manifest.json"), "utf8")) as {
  callback_urls: string[];
  setup_url: string;
  default_permissions: Record<string, string>;
};
const appUrl = () => process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${process.env.E2E_PORT || "3100"}`;
/** The manifest's address, on the server under test. */
const onApp = (address: string) => new URL(new URL(address).pathname, appUrl()).toString();

const accounts = new Map<string, Account>();
const codes = new Map<string, Grant>();
const installationTokens = new Map<string, { installation: number; repository: number; permissions: Record<string, string> }>();
/** The app's requests about an account that wait while a test holds the answers, by login. */
const held = new Map<string, (() => void)[]>();
// Not from 1: a server left running from another run may still hold its tokens.
let lastId = Date.now();

const accountOf = (installation: number) => [...accounts.values()].find((account) => account.installation?.id === installation);
const secret = (prefix: string) => `${prefix}_${randomBytes(18).toString("hex")}`;
const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function appSignature(jwt: string) {
  const [header, claims, signature] = jwt.split(".");
  const key = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!key || !signature || !verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), createPublicKey(key), Buffer.from(signature, "base64url"))) return false;
  const { iss, iat, exp } = JSON.parse(Buffer.from(claims, "base64url").toString()) as Record<string, unknown>;
  const now = Date.now() / 1000;
  return iss === E2E_GITHUB_APP.id && typeof iat === "number" && iat <= now && typeof exp === "number" && exp > now && exp <= now + 600;
}

const apiRepository = ({ id, name, private: isPrivate, defaultBranch, issues, pulls }: Repository) => ({
  id,
  full_name: name,
  html_url: `https://github.com/${name}`,
  private: isPrivate,
  description: "What we're building",
  stargazers_count: 3,
  forks_count: 1,
  open_issues_count: issues.length + pulls.length,
  default_branch: defaultBranch,
});

const newItem = (number: number, title: string): Item => ({
  number,
  title,
  body: "",
  branch: `change-${number}`,
  author: "mona",
  labels: [],
  assignees: [],
  draft: false,
  state: "open",
  created_at: "2026-10-20T15:00:00Z",
  updated_at: "2026-10-20T15:00:00Z",
  closed_at: null,
  merged_at: null,
});

/** Pull requests are numbered from 21 and issues from 1, and none gets another's number, which they share on GitHub. */
const FIRST = { pulls: 21, issues: 1 };

function addItems(repository: Repository, kind: "pulls" | "issues", titles: string[]) {
  const taken = new Set([...repository.pulls, ...repository.issues].map((item) => item.number));
  let number = FIRST[kind];
  for (const title of titles) {
    while (taken.has(number)) number += 1;
    taken.add(number);
    repository[kind].push(newItem(number, title));
  }
}

/** Opens or changes one of a repository's pull requests or issues now, in whole seconds like GitHub's times. */
function changeItem(repository: Repository, kind: "pulls" | "issues", { number, close, merge, reopen, ...fields }: ItemChange) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  let item = repository[kind].find((existing) => existing.number === number);
  if (!item) {
    addItems(repository, kind, ["A change"]);
    item = repository[kind].at(-1)!;
    item.created_at = now;
  }
  Object.assign(item, fields, { updated_at: now });
  if (close || merge) Object.assign(item, { state: "closed", closed_at: now });
  if (merge) item.merged_at = now;
  if (reopen) Object.assign(item, { state: "open", closed_at: null });
  return item;
}

/** Ends a new run of a workflow now, or one that runs again. */
function changeRun(repository: Repository, { workflow: name, run_number, conclusion = "success", ...fields }: RunChange) {
  const runs = repository.runs.filter((run) => run.workflow.name === name);
  let run = runs.find((existing) => existing.run_number === run_number);
  if (!run) {
    const workflow = runs[0]?.workflow ?? { id: (lastId += 1), name };
    const commit = { branch: repository.defaultBranch, sha: randomBytes(20).toString("hex"), message: "Change the plans" };
    run = { id: (lastId += 1), workflow, run_number: (runs.at(-1)?.run_number ?? 0) + 1, name, event: "push", conclusion, ...commit, updated_at: "" };
    repository.runs.push(run);
  }
  return Object.assign(run, fields, { conclusion, updated_at: new Date().toISOString().replace(/\.\d+Z$/, "Z") });
}

const apiRun = ({ id: repositoryId, name: repositoryName }: Repository, { id, workflow, run_number, name, event, conclusion, branch, sha, message, updated_at }: Run) => ({
  id,
  name,
  workflow_id: workflow.id,
  run_number,
  event,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  head_branch: branch,
  head_sha: sha,
  head_commit: { id: sha, message },
  html_url: `https://github.com/${repositoryName}/actions/runs/${id}`,
  updated_at,
  repository: { id: repositoryId, full_name: repositoryName },
  head_repository: { id: repositoryId, full_name: repositoryName },
});

/** The runs GitHub lists, the last one first: those of a branch, and those that ended, when asked. */
function runsOf(repository: Repository, params: URLSearchParams) {
  const [branch, status] = [params.get("branch"), params.get("status")];
  const runs = repository.runs.map((run) => apiRun(repository, run)).filter((run) => (!branch || run.head_branch === branch) && (!status || run.status === status));
  return { total_count: runs.length, workflow_runs: runs.reverse().slice(0, Number(params.get("per_page") ?? 30)) };
}

const apiLabel = (name: string, index: number) => ({ id: index + 1, name, color: "d73a4a", default: false });

const apiItem = (name: string, item: Item, kind: "pull" | "issues") => ({
  number: item.number,
  title: item.title,
  body: item.body,
  html_url: `https://github.com/${name}/${kind}/${item.number}`,
  user: { login: item.author },
  labels: item.labels.map(apiLabel),
  assignees: item.assignees.map((login) => ({ login })),
  state: item.state,
  created_at: item.created_at,
  updated_at: item.updated_at,
  closed_at: item.closed_at,
});
const apiPull = (name: string, item: Item) => ({ ...apiItem(name, item, "pull"), draft: item.draft, merged_at: item.merged_at, head: { ref: item.branch } });
/** As an issue, which GitHub counts pull requests as too: no branch, and the merge is told elsewhere. */
const apiPullAsIssue = (name: string, item: Item) => ({ ...apiItem(name, item, "pull"), draft: item.draft, pull_request: { merged_at: item.merged_at } });

/**
 * A page of a list as GitHub gives it: the open ones unless asked for others, the last changed first, or the oldest first
 * for an import (#489). `next` is what asks for the page after it: its number, with a cursor that holds on to its place
 * while issues come and go, or null on the last page.
 */
function pageOf<T extends { number: number; state: string; created_at: string; updated_at: string }>(items: T[], params: URLSearchParams) {
  const size = Number(params.get("per_page") ?? 30);
  const number = Number(params.get("page") ?? 1);
  const state = params.get("state") ?? "open";
  const oldestFirst = params.get("sort") === "created" && params.get("direction") === "asc";
  const listed = items
    .filter((item) => state === "all" || item.state === state)
    .sort((a, b) => (oldestFirst ? a.created_at.localeCompare(b.created_at) || a.number - b.number : b.updated_at.localeCompare(a.updated_at)));
  const cursorOf = (item: T) => Buffer.from(`${item.created_at} ${item.number}`).toString("base64");
  const after = params.get("after");
  const first = after === null ? (number - 1) * size : listed.findIndex((item) => cursorOf(item) === after) + 1;
  const page = listed.slice(first, first + size);
  const next = first + size < listed.length ? new URLSearchParams({ ...Object.fromEntries(params), page: String(number + 1), after: cursorOf(page.at(-1)!) }) : null;
  return { page, next };
}

/** What GitHub answers when it opens no issue for the app. */
const REFUSALS: Record<Exclude<IssueRefusal, "lost">, { status: number; message: string }> = {
  off: { status: 410, message: "Issues has been disabled in this repository." },
  archived: { status: 403, message: "Repository was archived so is read-only." },
  limit: { status: 403, message: "You have exceeded a secondary rate limit and have been temporarily blocked from content creation." },
};

/**
 * Opens an issue as the app, the way GitHub does: with the labels it names, which GitHub makes when the repository hasn't
 * them, and for the people it names, or not at all when one of them can't have it.
 */
function openIssue(repository: Repository, { title, body = "", labels = [], assignees = [] }: { title?: string; body?: string; labels?: string[]; assignees?: string[] }) {
  const known = (list: string[], name: string) => list.find((existing) => existing.toLowerCase() === name.toLowerCase());
  if (!title || title.length > 256 || body.length > 65_536 || !assignees.every((login) => known(repository.assignable, login))) return null;
  for (const label of labels) if (!known(repository.labels, label)) repository.labels.push(label);
  return changeItem(repository, "issues", {
    title,
    body,
    author: `${E2E_GITHUB_APP.slug}[bot]`,
    labels: labels.map((label) => known(repository.labels, label)!),
    assignees: assignees.map((login) => known(repository.assignable, login)!),
  });
}

/** Answers the App's part of GitHub; false when the request isn't part of it. */
export async function answerGithubApp(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks).toString("utf8");
  const json = (status: number, value: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    return true;
  };
  const redirect = (address: string, params: Record<string, string | null>) => {
    const to = new URL(address);
    for (const [name, value] of Object.entries(params)) if (value !== null) to.searchParams.set(name, value);
    response.writeHead(302, { Location: to.toString() }).end();
    return true;
  };
  const page = (title: string, form: string) => {
    response
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>${title}</title><h1>${title}</h1><form method="post">${form}</form></html>`);
    return true;
  };
  const [, bearer] = /^Bearer (.+)$/.exec(request.headers.authorization ?? "") ?? [];
  const route = `${request.method} ${url.pathname}`;

  // ---- For the tests ------------------------------------------------------------------------------------------------
  const [, testLogin, testAction] = /^\/test\/accounts\/([\w-]+)(?:\/(\w+))?$/.exec(url.pathname) ?? [];
  if (testLogin) {
    if (request.method === "PUT") {
      const { repositories, installed, authorized = false, needsApproval = false } = JSON.parse(body) as AccountOptions;
      const made = repositories.map(({ name, private: isPrivate = false, pulls = [], issues = [], labels = [], assignable = [] }) => {
        const repository: Repository = { id: (lastId += 1), name, private: isPrivate, defaultBranch: "main", pulls: [], issues: [], labels, assignable, runs: [] };
        addItems(repository, "issues", issues);
        addItems(repository, "pulls", pulls);
        return repository;
      });
      accounts.set(testLogin, {
        login: testLogin,
        authorized,
        needsApproval,
        repositories: made,
        installation: installed
          ? { id: (lastId += 1), repositories: made.filter(({ name }) => installed.includes(name)).map(({ id }) => id), suspended: false }
          : null,
        personTokens: [],
        timesAsked: 0,
        codesTried: 0,
        installationTokens: [],
        requests: [],
        refusal: null,
      });
    }
    const account = accounts.get(testLogin);
    if (!account) return json(404, {});
    if (testAction === "uninstall") account.installation = null;
    if (testAction === "suspend" && account.installation) account.installation.suspended = true;
    if (testAction === "refuse") account.refusal = (JSON.parse(body) as { refusal: Refusal | null }).refusal;
    if (testAction === "hold") held.set(testLogin, []);
    if (testAction === "release") {
      const waiting = held.get(testLogin) ?? [];
      held.delete(testLogin);
      for (const go of waiting) go();
    }
    if (testAction && ["pulls", "issues", "runs", "rename", "branch"].includes(testAction)) {
      const { repository: name, to = "", ...change } = JSON.parse(body) as { repository: string; to?: string };
      const repository = account.repositories.find((existing) => existing.name === name);
      if (!repository) return json(404, {});
      if (testAction === "pulls" || testAction === "issues") return json(200, changeItem(repository, testAction, change));
      if (testAction === "runs") return json(200, changeRun(repository, change as RunChange));
      if (testAction === "rename") repository.name = to;
      else repository.defaultBranch = to;
    }
    return json(200, { ...account, waiting: held.get(testLogin)?.length ?? 0 });
  }

  // ---- The website, as whoever this browser is logged in as --------------------------------------------------------
  const login = /(?:^|;\s*)github_login=([\w-]+)/.exec(request.headers.cookie ?? "")?.[1];
  const visitor = accounts.get(login ?? "");
  const state = url.searchParams.get("state");

  if (url.pathname === "/login/oauth/authorize") {
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const challenge = url.searchParams.get("code_challenge") ?? "";
    const registered = manifest.callback_urls.map(onApp).includes(redirectUri);
    if (!visitor || !registered || url.searchParams.get("client_id") !== E2E_GITHUB_APP.clientId || url.searchParams.get("code_challenge_method") !== "S256" || !challenge) {
      return json(400, { message: "Not a request GitHub would take" });
    }
    if (new URLSearchParams(body).has("cancel")) return redirect(redirectUri, { error: "access_denied", state });
    if (request.method === "POST") visitor.authorized = true;
    if (!visitor.authorized) {
      visitor.timesAsked += 1;
      return page("Authorize AI Multi", `<button>Authorize AI Multi</button> <button name="cancel">Cancel</button>`);
    }
    const code = secret("code");
    codes.set(code, { login: visitor.login, redirectUri, challenge, used: false });
    return redirect(redirectUri, { code, state });
  }

  if (url.pathname === `/apps/${E2E_GITHUB_APP.slug}/installations/new`) {
    if (!visitor) return json(404, {});
    const { installation, needsApproval, repositories } = visitor;
    if (request.method === "POST") {
      if (needsApproval) return redirect(onApp(manifest.setup_url), { setup_action: "request", state });
      const chosen = new URLSearchParams(body).getAll("repository").map(Number);
      visitor.installation = { id: installation?.id ?? (lastId += 1), repositories: chosen, suspended: false };
      return redirect(onApp(manifest.setup_url), { installation_id: String(visitor.installation.id), setup_action: installation ? "update" : "install", state });
    }
    const boxes = repositories.map(({ id, name }) => {
      const checked = installation?.repositories.includes(id) ? " checked" : "";
      return `<p><label><input type="checkbox" name="repository" value="${id}"${checked}> ${escapeHtml(name)}</label></p>`;
    });
    return page(installation ? "AI Multi" : "Install AI Multi", `${boxes.join("")}<button>${needsApproval ? "Request" : installation ? "Save" : "Install"}</button>`);
  }

  if (route === "POST /login/oauth/access_token") {
    const form = new URLSearchParams(body);
    const grant = codes.get(form.get("code") ?? "");
    const owner = grant && accounts.get(grant.login);
    if (!grant || !owner) return json(200, { error: "bad_verification_code" });
    owner.codesTried += 1;
    const valid =
      !grant.used &&
      form.get("client_id") === E2E_GITHUB_APP.clientId &&
      form.get("client_secret") === E2E_GITHUB_APP.clientSecret &&
      form.get("redirect_uri") === grant.redirectUri &&
      createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === grant.challenge;
    grant.used = true;
    // GitHub refuses with a 200.
    if (!valid) return json(200, { error: "bad_verification_code" });
    const token = secret("ghu");
    owner.personTokens.push(token);
    return json(200, { access_token: token, token_type: "bearer", scope: "", expires_in: 28_800, refresh_token: secret("ghr"), refresh_token_expires_in: 15_897_600 });
  }

  // ---- The API, as the person ----------------------------------------------------------------------------------------
  const person = bearer?.startsWith("ghu_") ? [...accounts.values()].find(({ personTokens }) => personTokens.includes(bearer)) : undefined;
  const personRepositories = /^\/user\/installations\/(\d+)\/repositories$/.exec(url.pathname);
  if (url.pathname === "/user" || url.pathname === "/user/installations" || personRepositories) {
    if (!person) return json(401, { message: "Bad credentials" });
    if (url.pathname === "/user") return json(200, { login: person.login });
    const { installation } = person;
    if (!personRepositories) {
      const installations = installation ? [{ id: installation.id, suspended_at: installation.suspended ? "2026-10-20T15:00:00Z" : null }] : [];
      return json(200, { total_count: installations.length, installations });
    }
    if (installation?.id !== Number(personRepositories[1])) return json(404, { message: "Not Found" });
    const repositories = person.repositories.filter(({ id }) => installation.repositories.includes(id)).map(apiRepository);
    return json(200, { total_count: repositories.length, repositories });
  }
  if (route === `DELETE /applications/${E2E_GITHUB_APP.clientId}/token`) {
    const basic = `Basic ${Buffer.from(`${E2E_GITHUB_APP.clientId}:${E2E_GITHUB_APP.clientSecret}`).toString("base64")}`;
    if (request.headers.authorization !== basic) return json(401, { message: "Bad credentials" });
    const { access_token: token } = JSON.parse(body) as { access_token: string };
    for (const account of accounts.values()) {
      if (!account.personTokens.includes(token)) continue;
      account.personTokens = account.personTokens.filter((kept) => kept !== token);
      // Their last token takes their authorization along, so GitHub asks again next time.
      if (!account.personTokens.length) account.authorized = false;
    }
    response.writeHead(204).end();
    return true;
  }

  // ---- The API, as the app -------------------------------------------------------------------------------------------
  const minting = /^POST \/app\/installations\/(\d+)\/access_tokens$/.exec(route);
  if (minting) {
    if (!appSignature(bearer ?? "")) return json(401, { message: "A JSON web token could not be decoded" });
    const account = accountOf(Number(minting[1]));
    if (!account?.installation) return json(404, { message: "Not Found" });
    if (account.installation.suspended) return json(403, { message: "This installation has been suspended" });
    const asked = JSON.parse(body) as Account["installationTokens"][number];
    const [repository] = asked.repository_ids;
    const allowed = Object.entries(asked.permissions).every(([name, level]) => level === "read" || manifest.default_permissions[name] === level);
    if (asked.repository_ids.length !== 1 || !account.installation.repositories.includes(repository) || !allowed) return json(422, { message: "Validation Failed" });
    account.installationTokens.push(asked);
    const token = secret("ghs");
    installationTokens.set(token, { installation: account.installation.id, repository, permissions: asked.permissions });
    return json(201, { token, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  }
  if (bearer?.startsWith("ghs_")) {
    const grant = installationTokens.get(bearer);
    const account = grant && accountOf(grant.installation);
    // Uninstalling ends the installation's tokens at once.
    if (!grant || !account) return json(401, { message: "Bad credentials" });
    if (account.installation?.suspended) return json(403, { message: "This installation has been suspended" });
    const waiting = held.get(account.login);
    // What opens an issue goes first once the test lets go, so the lists that waited with it have the issue.
    if (waiting) await new Promise<void>((go) => (request.method === "POST" ? waiting.unshift(go) : waiting.push(go)));
    const repository = account.repositories.find(({ id }) => id === grant.repository);
    const answer = (status: number, value: unknown) => {
      account.requests.push({ path: `${url.pathname}${url.search}`, status });
      if (status !== 304) return json(status, value);
      response.writeHead(304).end();
      return true;
    };
    /** A list with its tag. While nothing on it changed, whoever sends the tag back gets only that. */
    const answerTagged = (list: unknown) => {
      const tag = `W/"${createHash("sha256").update(JSON.stringify(list)).digest("hex")}"`;
      response.setHeader("ETag", tag);
      return request.headers["if-none-match"] === tag ? answer(304, null) : answer(200, list);
    };
    if (!repository || !account.installation?.repositories.includes(repository.id)) return answer(404, { message: "Not Found" });
    const { id, name, pulls, issues } = repository;
    if (url.pathname === "/search/issues") {
      // Only the repository's name as it is now finds anything.
      const [, asked, state] = /^repo:(\S+) is:issue state:(open|closed)$/.exec(url.searchParams.get("q") ?? "") ?? [];
      if (asked !== name) return answer(422, { message: "Validation Failed" });
      return answer(200, { total_count: issues.filter((item) => item.state === state).length, incomplete_results: false, items: [] });
    }
    if (url.pathname === `/repositories/${id}`) return answer(200, apiRepository(repository));
    const base = [`/repositories/${id}`, `/repos/${name}`].find((start) => url.pathname.startsWith(`${start}/`));
    if (base && request.method === "POST" && url.pathname === `${base}/issues`) {
      if (grant.permissions.issues !== "write") return answer(403, { message: "Resource not accessible by integration" });
      const refusal = account.refusal === "runs" ? null : account.refusal;
      if (refusal && refusal !== "lost") return answer(REFUSALS[refusal].status, { message: REFUSALS[refusal].message });
      const opened = openIssue(repository, JSON.parse(body) as Parameters<typeof openIssue>[1]);
      if (!opened) return answer(422, { message: "Validation Failed" });
      if (refusal !== "lost") return answer(201, apiItem(name, opened, "issues"));
      request.socket.destroy();
      return true;
    }
    if (base && url.pathname === `${base}/labels`) {
      const size = Number(url.searchParams.get("per_page") ?? 30);
      const first = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
      if (first + size < repository.labels.length) response.setHeader("Link", `<https://api.github.com/repositories/${id}/labels?per_page=${size}&page=${first / size + 2}>; rel="next"`);
      return answer(200, repository.labels.map(apiLabel).slice(first, first + size));
    }
    if (base && url.pathname.startsWith(`${base}/actions/`)) {
      if (grant.permissions.actions !== "read") return answer(403, { message: "Resource not accessible by integration" });
      if (account.refusal === "runs") return answer(502, { message: "Server Error" });
      if (url.pathname === `${base}/actions/runs`) return answerTagged(runsOf(repository, url.searchParams));
      const workflows = [...new Map(repository.runs.map(({ workflow }) => [workflow.id, workflow])).values()];
      return url.pathname === `${base}/actions/workflows` ? answer(200, { total_count: workflows.length, workflows }) : answer(404, { message: "Not Found" });
    }
    const [, kind, number] = /^\/(pulls|issues)(?:\/(\d+))?$/.exec(base ? url.pathname.slice(base.length) : "") ?? [];
    if (!kind) return answer(404, { message: "Not Found" });
    const all = kind === "pulls" ? pulls.map((item) => apiPull(name, item)) : [...pulls.map((item) => apiPullAsIssue(name, item)), ...issues.map((item) => apiItem(name, item, "issues"))];
    if (number) {
      const found = all.find((item) => item.number === Number(number));
      return found ? answer(200, found) : answer(404, { message: "Not Found" });
    }
    const { page, next } = pageOf(all, url.searchParams);
    if (next) response.setHeader("Link", `<https://api.github.com/repositories/${id}/${kind}?${next}>; rel="next"`);
    return answerTagged(page);
  }
  return false;
}

/** Logs `context`'s browser in to a GitHub account of its own. Repository names get its login in front. */
export async function loginToGithub(context: BrowserContext, { repositories, installed, ...options }: AccountOptions) {
  const login = `mona-${randomBytes(4).toString("hex")}`;
  const stub = `http://127.0.0.1:${Number(process.env.E2E_PORT || "3100") + 1000}`;
  const full = (name: string) => `${login}/${name}`;
  const ask = async (action = "", init: RequestInit = {}) => {
    const response = await fetch(`${stub}/test/accounts/${login}${action}`, init);
    if (!response.ok) throw new Error(`GitHub's stand-in answered ${response.status}`);
    return (await response.json()) as Account & { waiting: number };
  };
  const account = { ...options, repositories: repositories.map((repository) => ({ ...repository, name: full(repository.name) })), installed: installed?.map(full) };
  await ask("", { method: "PUT", body: JSON.stringify(account) });
  await context.addCookies([{ name: "github_login", value: login, url: stub }]);
  const change = async <Changed>(kind: "pulls" | "issues" | "runs", repository: string, fields: object) => {
    const response = await fetch(`${stub}/test/accounts/${login}/${kind}`, { method: "POST", body: JSON.stringify({ ...fields, repository: full(repository) }) });
    if (!response.ok) throw new Error(`GitHub's stand-in answered ${response.status}`);
    return (await response.json()) as Changed;
  };
  return {
    login,
    full,
    state: () => ask(),
    uninstall: () => ask("/uninstall", { method: "POST" }),
    suspend: () => ask("/suspend", { method: "POST" }),
    /** Keeps the answers to the app's requests back until `release`. `state` says how many wait. */
    hold: () => ask("/hold", { method: "POST" }),
    release: () => ask("/release", { method: "POST" }),
    /** Opens a pull request, or with `number`, changes, merges, closes or reopens one. */
    pull: (repository: string, fields: ItemChange) => change<Item>("pulls", repository, fields),
    issue: (repository: string, fields: ItemChange) => change<Item>("issues", repository, fields),
    /** Ends a run of a workflow on the default branch, which passes unless `conclusion` says otherwise, or with `run_number`, runs one again. */
    run: (repository: string, fields: RunChange) => change<Run>("runs", repository, fields),
    /** Makes `to` the default branch. */
    setDefaultBranch: (repository: string, to: string) => ask("/branch", { method: "POST", body: JSON.stringify({ repository: full(repository), to }) }),
    /** From now on, GitHub opens no issue for the app, doesn't say that it did, or fails to list the workflows' runs. `null` ends that. */
    refuse: (refusal: Refusal | null) => ask("/refuse", { method: "POST", body: JSON.stringify({ refusal }) }),
    rename: (repository: string, to: string) => ask("/rename", { method: "POST", body: JSON.stringify({ repository: full(repository), to: full(to) }) }),
  };
}
