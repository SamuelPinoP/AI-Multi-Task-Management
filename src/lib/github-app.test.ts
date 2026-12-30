import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import test, { type TestContext } from "node:test";
import {
  confirmGithubAccount,
  githubAccountUrl,
  githubAppJwt,
  githubAppSettings,
  githubInstallations,
  githubInstallUrl,
  type GithubAccountProblem,
  type GithubAppSettings,
} from "./github-app";
import { LABEL_NAME_MAX } from "./labels";

// A fake GitHub (#487), as fetch sees it. The key is made for this test only.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
// GitHub's key files are PKCS#1 ("BEGIN RSA PRIVATE KEY").
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const ENV = {
  GITHUB_APP_ID: "123456",
  GITHUB_APP_SLUG: "ai-multi",
  GITHUB_APP_CLIENT_ID: "Iv23liTestClient",
  GITHUB_APP_CLIENT_SECRET: "test-client-secret",
  GITHUB_APP_PRIVATE_KEY: PEM,
};
const SETTINGS = githubAppSettings(ENV) as GithubAppSettings;
const NOON = Date.UTC(2026, 11, 21, 12);
const MINUTE = 60_000;
const CONNECTION = { installationId: "501", repositoryId: "9001" };

type Call = { method: string; url: string; headers: Headers; body: string; cache: RequestCache | undefined };
type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };

/** Answers each request with `respond`, and keeps them all. */
function fakeFetch(respond: (call: Call) => Answer | Promise<Answer>) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: String(input), headers: new Headers(init?.headers), body: String(init?.body ?? ""), cache: init?.cache };
    calls.push(call);
    const { status = 200, body, headers } = await respond(call);
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
  }) as typeof globalThis.fetch;
  return { fetch, calls, to: (path: string) => calls.filter((call) => new URL(call.url).pathname === path) };
}

const MINT = "/app/installations/501/access_tokens";
const READ = "/repositories/9001";
const REPOSITORY = { id: 9001, full_name: "acme/secret-plans", html_url: "https://github.com/acme/secret-plans", private: true, open_issues_count: 2, default_branch: "main" };

/** A GitHub where the App is installed on acme/secret-plans; `overrides` answers first. */
function installedGithub(now: () => number, overrides: (call: Call) => Answer | undefined = () => undefined) {
  let minted = 0;
  return fakeFetch((call) => {
    const path = new URL(call.url).pathname;
    const override = overrides(call);
    if (override) return override;
    if (path === MINT) return { status: 201, body: { token: `ghs_token-${++minted}`, expires_at: new Date(now() + 60 * MINUTE).toISOString() } };
    if (path === READ) return { body: REPOSITORY };
    if (path.endsWith("/pulls")) return { body: [{ number: 4, title: "Plan B", html_url: "https://github.com/acme/secret-plans/pull/4", user: { login: "mona" } }] };
    if (path.endsWith("/issues")) return { body: [{ number: 4, title: "Plan B", pull_request: {} }, { number: 3, title: "Plan A" }] };
    return { status: 404 };
  });
}

/** Collects what's logged, and checks that none of it is a secret. */
function watchLog(t: TestContext) {
  const logged: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logged.push(args));
  return () => {
    const text = JSON.stringify(logged);
    assert.ok(!/ghs_|ghu_|PRIVATE KEY|test-client-secret|the-code/.test(text), text);
    return logged;
  };
}

test("the app needs all five settings, and reads a key pasted with \\n", () => {
  assert.equal(githubAppSettings({}), null);
  for (const name of Object.keys(ENV)) assert.equal(githubAppSettings({ ...ENV, [name]: " " }), null, `${name} missing`);
  assert.deepEqual(SETTINGS, {
    appId: "123456",
    slug: "ai-multi",
    clientId: "Iv23liTestClient",
    clientSecret: "test-client-secret",
    privateKey: PEM.trim(),
    apiUrl: "https://api.github.com",
    webUrl: "https://github.com",
  });
  assert.equal(githubAppSettings({ ...ENV, GITHUB_APP_PRIVATE_KEY: PEM.replace(/\n/g, "\\n") })?.privateKey.trim(), PEM.trim());
  // The tests' stand-in plays both the API and the website.
  const standIn = githubAppSettings({ ...ENV, GITHUB_API_URL: "http://127.0.0.1:4100/" });
  assert.equal(standIn?.apiUrl, "http://127.0.0.1:4100");
  assert.equal(standIn?.webUrl, "http://127.0.0.1:4100");
  assert.equal(githubAppSettings({ ...ENV, GITHUB_API_URL: "https://api.github.com" })?.webUrl, "https://github.com");
});

test("the JWT is signed with the app's key and stays inside GitHub's ten minutes", () => {
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
  for (const type of ["pkcs1", "pkcs8"] as const) {
    const [header, claims, signature] = githubAppJwt({ appId: "123456", privateKey: privateKey.export({ type, format: "pem" }).toString() }, NOON + 999).split(".");
    assert.deepEqual(read(header), { alg: "RS256", typ: "JWT" });
    assert.deepEqual(read(claims), { iat: NOON / 1000 - 60, exp: NOON / 1000 + 540, iss: "123456" });
    assert.ok(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url")), `signed with the ${type} key`);
  }
});

test("a token opens one repository for reading, and is kept until a minute before it expires", async () => {
  let now = NOON;
  const github = installedGithub(() => now);
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => now });

  const first = await installations.repository(CONNECTION);
  assert.equal("repository" in first && first.repository.full_name, "acme/secret-plans");
  const [mint] = github.to(MINT);
  assert.equal(mint.method, "POST");
  assert.equal(mint.headers.get("authorization"), `Bearer ${githubAppJwt(SETTINGS, NOON)}`);
  assert.deepEqual(JSON.parse(mint.body), { repository_ids: [9001], permissions: { metadata: "read", issues: "read", pull_requests: "read" } });
  assert.equal(github.to(READ)[0].headers.get("authorization"), "Bearer ghs_token-1");

  now += 58 * MINUTE;
  await installations.repository(CONNECTION);
  assert.equal(github.to(MINT).length, 1, "the same token, 58 minutes on");
  now += MINUTE;
  await installations.repository(CONNECTION);
  assert.equal(github.to(MINT).length, 2, "a new one in its last minute");
  assert.equal(github.to(READ).at(-1)?.headers.get("authorization"), "Bearer ghs_token-2");

  // Another repository of the same installation gets a token of its own.
  await installations.repository({ installationId: "501", repositoryId: "9002" });
  assert.deepEqual(JSON.parse(github.to(MINT)[2].body).repository_ids, [9002]);
  assert.ok(github.calls.every((call) => call.cache === "no-store"), "nothing private or secret reaches Next's data cache");
});

test("reads that start at once share one request for a token", async () => {
  const github = installedGithub(() => NOON);
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  await Promise.all([installations.repository(CONNECTION), installations.repository(CONNECTION), installations.repository(CONNECTION)]);
  assert.equal(github.to(MINT).length, 1);
  assert.equal(github.to(READ).length, 3);
});

test("a token GitHub stopped taking is replaced, which finds out that the app was uninstalled", async () => {
  let now = NOON;
  let revoked = "";
  let uninstalled = false;
  const github = installedGithub(
    () => now,
    (call) => {
      if (uninstalled && new URL(call.url).pathname === MINT) return { status: 404 };
      if (call.headers.get("authorization") === `Bearer ${revoked}`) return { status: 401 };
    },
  );
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => now });
  await installations.repository(CONNECTION);

  now += 10 * MINUTE;
  revoked = "ghs_token-1";
  assert.ok("repository" in (await installations.repository(CONNECTION)));
  assert.deepEqual(
    github.to(READ).map((call) => call.headers.get("authorization")),
    ["Bearer ghs_token-1", "Bearer ghs_token-1", "Bearer ghs_token-2"],
  );

  // Uninstalling ends every token, and GitHub gives no more.
  now += 10 * MINUTE;
  revoked = "ghs_token-2";
  uninstalled = true;
  assert.deepEqual(await installations.summary(CONNECTION), { problem: "uninstalled" });
});

test("an app uninstalled or suspended seconds after a token was given shows at once", async (t) => {
  const log = watchLog(t);
  for (const { read, mint, problem } of [
    { read: 401, mint: 404, problem: "uninstalled" },
    { read: 403, mint: 403, problem: "suspended" },
  ]) {
    let stopped = false;
    const waits: number[] = [];
    const github = installedGithub(
      () => NOON,
      (call) => (stopped ? { status: new URL(call.url).pathname === MINT ? mint : read } : undefined),
    );
    const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON, wait: async (ms) => waits.push(ms) });
    assert.ok("repository" in (await installations.repository(CONNECTION)));
    stopped = true;
    assert.deepEqual(await installations.summary(CONNECTION), { problem });
    assert.deepEqual(waits, [1000], "a new token gets a second try before it's replaced");
  }
  assert.deepEqual(log(), []);
});

test("a token some of GitHub's servers don't know yet is tried again a moment later", async (t) => {
  const log = watchLog(t);
  let refusals = 1;
  const waits: number[] = [];
  const github = installedGithub(
    () => NOON,
    (call) => (new URL(call.url).pathname === READ && refusals-- > 0 ? { status: 401 } : undefined),
  );
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON, wait: async (ms) => waits.push(ms) });
  assert.ok("repository" in (await installations.repository(CONNECTION)));
  assert.deepEqual(waits, [1000]);
  assert.equal(github.to(MINT).length, 1, "with the same token");

  // It doesn't go on forever.
  refusals = 10;
  assert.deepEqual(await installations.repository(CONNECTION), { problem: "unavailable" });
  assert.equal(github.to(READ).length, 5);
  assert.deepEqual(log(), [["github_app_request_failed", { step: "installation-read", status: 401 }]]);
});

test("what stops a repository from being read says what to do about it", async (t) => {
  const log = watchLog(t);
  const withMint = (answer: Answer) => {
    const github = installedGithub(() => NOON, (call) => (new URL(call.url).pathname === MINT ? answer : undefined));
    return githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON }).repository(CONNECTION);
  };
  assert.deepEqual(await withMint({ status: 404 }), { problem: "uninstalled" });
  assert.deepEqual(await withMint({ status: 403 }), { problem: "suspended" });
  assert.deepEqual(await withMint({ status: 422 }), { problem: "not-included" });
  assert.deepEqual(await withMint({ status: 403, headers: { "x-ratelimit-remaining": "0" } }), { problem: "rate-limited" });
  assert.deepEqual(await withMint({ status: 403, headers: { "retry-after": "60" } }), { problem: "rate-limited" });
  assert.deepEqual(await withMint({ status: 429 }), { problem: "rate-limited" });
  assert.deepEqual(log(), [], "none of these is this server's fault");
  assert.deepEqual(await withMint({ status: 500 }), { problem: "unavailable" });
  assert.deepEqual(await withMint({ status: 201, body: { token: "ghs_no-expiry" } }), { problem: "unavailable" });

  // Taken out of the installation while a token still worked, or an answer about another repository.
  for (const answer of [{ status: 404 }, { body: { ...REPOSITORY, id: 1 } }, { body: null }]) {
    const github = installedGithub(() => NOON, (call) => (new URL(call.url).pathname === READ ? answer : undefined));
    assert.deepEqual(await githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON }).repository(CONNECTION), { problem: "not-included" });
  }

  const offline = githubInstallations(SETTINGS, { fetch: async () => Promise.reject(new TypeError("fetch failed")) });
  assert.deepEqual(await offline.repository(CONNECTION), { problem: "unavailable" });
  // A key that isn't one fails before anything is sent, and stays out of the log.
  const badKey = githubInstallations({ ...SETTINGS, privateKey: "-----BEGIN RSA PRIVATE KEY-----\nnot a key" }, { fetch: async () => assert.fail("nothing to send") });
  assert.deepEqual(await badKey.repository(CONNECTION), { problem: "unavailable" });
  assert.deepEqual(
    log().map(([event, details]) => [event, (details as { step: string }).step]),
    [
      ["github_app_request_failed", "installation-token"],
      ["github_app_request_failed", "installation-token"],
      ["github_app_request_failed", "installation-read"],
      ["github_app_request_failed", "installation-read"],
    ],
  );
});

test("a connected repository's summary follows its name on GitHub, and says that it's private", async () => {
  const github = installedGithub(
    () => NOON,
    (call) => (new URL(call.url).pathname === READ ? { body: { ...REPOSITORY, full_name: "acme/renamed plans", html_url: "https://github.com/acme/renamed-plans", default_branch: "trunk" } } : undefined),
  );
  const result = await githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON }).summary(CONNECTION);
  assert.ok("summary" in result);
  assert.equal(result.summary.private, true);
  assert.equal(result.summary.url, "https://github.com/acme/renamed-plans");
  assert.equal(result.defaultBranch, "trunk", "a project follows it to another default branch too (#491)");
  assert.deepEqual(result.summary.pulls.map(({ number, author }) => ({ number, author })), [{ number: 4, author: "mona" }]);
  assert.deepEqual(result.summary.issues.map(({ number }) => number), [3], "GitHub's issues list also holds the pull requests");
  assert.equal(github.to("/repos/acme/renamed%20plans/pulls").length, 1);
  assert.equal(github.to("/repos/acme/renamed%20plans/issues").length, 1);
});

/** `count` pull requests, #1 the first opened; each changed a minute after the one before it, the last at noon. */
const changedPulls = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    number: count - index,
    title: `Pull ${count - index}`,
    html_url: `https://github.com/acme/secret-plans/pull/${count - index}`,
    user: { login: "mona" },
    state: "open",
    updated_at: new Date(NOON - index * MINUTE).toISOString(),
    head: { ref: `am-${count - index}-work` },
  }));

/** GitHub's lists of them, a page at a time with an ETag, as the API gives them. */
const pagesOf = (items: ReturnType<typeof changedPulls>, etag = 'W/"1"') => (call: Call) => {
  const url = new URL(call.url);
  if (url.pathname !== `${READ}/pulls`) return undefined;
  if (call.headers.get("if-none-match") === etag) return { status: 304, headers: { etag } };
  const page = Number(url.searchParams.get("page"));
  const size = Number(url.searchParams.get("per_page"));
  return { body: items.slice((page - 1) * size, page * size), headers: { etag: page === 1 ? etag : `W/"page-${page}"` } };
};

test("what changed is read back to the last run, and asked for again with the first page's ETag (#283)", async () => {
  const github = installedGithub(() => NOON, pagesOf(changedPulls(100)));
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  const read = (options: { etag?: string | null; since?: Date | null; pages?: number }) =>
    installations.changes(CONNECTION, "PULL_REQUEST", { repo: "acme/secret-plans", etag: null, since: null, pages: 10, ...options });
  const asked = () => github.to(`${READ}/pulls`).map((call) => [new URL(call.url).searchParams.get("page"), call.headers.get("if-none-match")]);

  const recent = await read({ since: new Date(NOON - 40 * MINUTE) });
  assert.ok("records" in recent && recent.records);
  assert.deepEqual([recent.records.length, recent.complete, recent.etag], [60, true, 'W/"1"'], "two pages reach it");
  assert.deepEqual(recent.records[0], {
    kind: "PULL_REQUEST",
    number: 100,
    url: "https://github.com/acme/secret-plans/pull/100",
    title: "Pull 100",
    author: "mona",
    state: "OPEN",
    changedAt: new Date(NOON),
    updatedAt: new Date(NOON),
    mergedAt: null,
    names: new Map([[100, "mentions"]]),
  });
  assert.deepEqual(asked(), [["1", null], ["2", null]]);
  const [first] = github.to(`${READ}/pulls`);
  assert.deepEqual(Object.fromEntries(new URL(first.url).searchParams), { state: "all", sort: "updated", direction: "desc", per_page: "30", page: "1" });
  assert.equal(first.cache, "no-store");

  // Nothing changed: one request, and nothing to read.
  const before = github.calls.length;
  assert.deepEqual(await read({ etag: 'W/"1"', since: new Date(NOON) }), { records: null, etag: 'W/"1"', complete: true });
  assert.equal(github.calls.length, before + 1);
  // Something did: only the first page is asked with it.
  const changed = await read({ etag: 'W/"0"', since: new Date(NOON - 40 * MINUTE) });
  assert.equal("records" in changed && changed.records?.length, 60);
  assert.deepEqual(github.calls.slice(before + 1).map((call) => call.headers.get("if-none-match")), ['W/"0"', null]);

  // As far as it may go, and to the very first one.
  const capped = await read({ pages: 2 });
  assert.deepEqual("records" in capped && [capped.records?.length, capped.complete], [60, false]);
  const all = await read({});
  assert.deepEqual("records" in all && [all.records?.length, all.complete], [100, true]);
});

test("a page GitHub doesn't give is a problem, not an end", async (t) => {
  const log = watchLog(t);
  const pages = pagesOf(changedPulls(100));
  const github = installedGithub(() => NOON, (call) => (new URL(call.url).searchParams.get("page") === "2" ? { status: 502 } : pages(call)));
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  assert.deepEqual(await installations.changes(CONNECTION, "PULL_REQUEST", { repo: "acme/secret-plans", etag: null, since: null, pages: 10 }), { problem: "unavailable" });
  assert.deepEqual(log(), [["github_app_request_failed", { step: "installation-read", status: 502 }]]);
});

test("a repository's issues come without the pull requests GitHub lists among them (#488)", async () => {
  // Every third one is a pull request, also the last of the second page.
  const items = changedPulls(100).map(({ head, ...item }, index) => {
    void head;
    return { ...item, created_at: item.updated_at, ...(index % 3 === 2 ? { pull_request: { merged_at: null } } : {}) };
  });
  const github = installedGithub(() => NOON, (call) => {
    const url = new URL(call.url);
    if (url.pathname !== `${READ}/issues`) return undefined;
    const [page, size] = [Number(url.searchParams.get("page")), Number(url.searchParams.get("per_page"))];
    return { body: items.slice((page - 1) * size, page * size), headers: { etag: `W/"page-${page}"` } };
  });
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  const read = await installations.changes(CONNECTION, "ISSUE", { repo: "acme/secret-plans", etag: null, since: new Date(NOON - 58 * MINUTE), pages: 10 });
  assert.ok("records" in read && read.records);
  assert.deepEqual([read.records.length, read.complete, read.etag], [40, true, 'W/"page-1"']);
  assert.deepEqual(read.records.slice(0, 3).map(({ kind, number, issue }) => [kind, number, issue?.openedAt.getTime()]), [
    ["ISSUE", 100, NOON],
    ["ISSUE", 99, NOON - MINUTE],
    ["ISSUE", 97, NOON - 3 * MINUTE],
  ]);
  // The pull request at the end of the second page says that the third one is older than the last run.
  assert.equal(github.to(`${READ}/issues`).length, 2);
});

test("a repository with its issues turned off has none, which is no problem", async (t) => {
  const log = watchLog(t);
  const github = installedGithub(() => NOON, ({ url }) => (new URL(url).pathname.startsWith(`${READ}/issues`) ? { status: 410, body: { message: "Issues are disabled for this repo" } } : undefined));
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  const read = await installations.changes(CONNECTION, "ISSUE", { repo: "acme/secret-plans", etag: 'W/"1"', since: null, pages: 10 });
  assert.deepEqual(read, { records: [], etag: null, complete: true });
  // One that was deleted, by its number.
  assert.deepEqual(await installations.item(CONNECTION, "ISSUE", 7, "acme/secret-plans"), { problem: "unavailable" });
  assert.deepEqual(log(), []);
});

test("one pull request or issue is read by its number, and an issue's address can be a pull request's (#283)", async () => {
  const [pull] = changedPulls(12);
  const issue = { number: 7, title: "Too bright", html_url: "https://github.com/acme/secret-plans/issues/7", user: { login: "hubot" }, state: "closed", closed_at: "2026-12-20T08:00:00Z", updated_at: "2026-12-21T08:00:00Z" };
  const github = installedGithub(() => NOON, ({ url }) => {
    const answers: Record<string, unknown> = { [`${READ}/pulls/12`]: pull, [`${READ}/issues/12`]: { ...pull, head: undefined, pull_request: { merged_at: null } }, [`${READ}/issues/7`]: issue };
    const body = answers[new URL(url).pathname];
    return body ? { body } : undefined;
  });
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  const read = async (kind: "PULL_REQUEST" | "ISSUE", number: number) => {
    const answer = await installations.item(CONNECTION, kind, number, "acme/secret-plans");
    return "record" in answer ? [answer.record.kind, answer.record.number, answer.record.state, [...answer.record.names.keys()]] : answer;
  };
  assert.deepEqual(await read("PULL_REQUEST", 12), ["PULL_REQUEST", 12, "OPEN", [12]]);
  assert.deepEqual(await read("ISSUE", 7), ["ISSUE", 7, "CLOSED", []]);
  assert.deepEqual(await read("ISSUE", 12), ["PULL_REQUEST", 12, "OPEN", [12]], "with its branch, which only the pull request has");
  assert.deepEqual(await read("PULL_REQUEST", 13), { problem: "not-included" });
});

/** A workflow's run on the default branch, as GitHub lists it. */
const apiRun = (id: number, fields: object = {}) => ({
  id,
  workflow_id: 70,
  run_number: id,
  name: "CI",
  event: "push",
  status: "completed",
  conclusion: "failure",
  head_branch: "main",
  head_sha: "598b4ae0d53602dac1dcf63e15db220d55d3ca2b",
  head_commit: { message: "Make it blue" },
  repository: { id: 9001 },
  head_repository: { id: 9001 },
  updated_at: new Date(NOON).toISOString(),
  ...fields,
});

/** GitHub's list of the default branch's last runs, with an ETag. */
const runsOf = (runs: object[], etag = 'W/"runs-1"') => (call: Call) => {
  if (new URL(call.url).pathname !== `${READ}/actions/runs`) return undefined;
  return call.headers.get("if-none-match") === etag ? { status: 304, headers: { etag } } : { body: { total_count: runs.length, workflow_runs: runs }, headers: { etag } };
};

test("a sync reads the default branch's last runs in one request, which says when nothing changed (#491)", async () => {
  const github = installedGithub(() => NOON, runsOf([apiRun(9, { conclusion: "cancelled" }), apiRun(8), apiRun(7, { workflow_id: 71, name: "Nightly", conclusion: "success" })]));
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  const read = await installations.checkRuns(CONNECTION, { branch: "main", etag: null });
  assert.ok("runs" in read && read.runs);
  // The cancelled one says nothing about the branch.
  assert.deepEqual(read.runs.map(({ workflowId, runId, runNumber, name, failed }) => ({ workflowId, runId, runNumber, name, failed })), [
    { workflowId: "70", runId: "8", runNumber: 8, name: "CI", failed: true },
    { workflowId: "71", runId: "7", runNumber: 7, name: "Nightly", failed: false },
  ]);
  assert.deepEqual([read.etag, read.branch], ['W/"runs-1"', "main"]);
  assert.deepEqual(
    github.calls.map((call) => new URL(call.url).pathname),
    [MINT, `${READ}/actions/runs`],
  );
  const [asked] = github.to(`${READ}/actions/runs`);
  assert.deepEqual(Object.fromEntries(new URL(asked.url).searchParams), { branch: "main", status: "completed", exclude_pull_requests: "true", per_page: "100" });
  assert.equal(asked.cache, "no-store");

  assert.deepEqual(await installations.checkRuns(CONNECTION, { branch: "main", etag: 'W/"runs-1"' }), { runs: null, etag: 'W/"runs-1"', branch: "main" });
  assert.equal(github.calls.length, 3);
});

test("a sync asks for the default branch once, when the project doesn't know it yet (#491)", async () => {
  const github = installedGithub(
    () => NOON,
    (call) => (new URL(call.url).pathname === READ ? { body: { ...REPOSITORY, default_branch: "release/2.x" } } : runsOf([])(call)),
  );
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  assert.deepEqual(await installations.checkRuns(CONNECTION, { branch: null, etag: null }), { runs: [], etag: 'W/"runs-1"', branch: "release/2.x" });
  assert.equal(new URL(github.to(`${READ}/actions/runs`)[0].url).searchParams.get("branch"), "release/2.x");
});

test("runs GitHub doesn't give are a problem, not a branch where everything passes (#491)", async (t) => {
  const log = watchLog(t);
  for (const status of [403, 502]) {
    const github = installedGithub(() => NOON, (call) => (new URL(call.url).pathname.includes("/actions/") ? { status } : undefined));
    const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON, wait: async () => {} });
    assert.ok("problem" in (await installations.checkRuns(CONNECTION, { branch: "main", etag: null })), String(status));
    assert.equal((await installations.workflowNames(CONNECTION)).size, 0);
  }
  assert.ok(log().length > 0);
});

test("an app that may not read runs still reads the rest (#491)", async (t) => {
  const log = watchLog(t);
  const asksFor = (call: Call) => (JSON.parse(call.body) as { permissions: Record<string, string> }).permissions;
  const github = installedGithub(() => NOON, (call) => (new URL(call.url).pathname === MINT && "actions" in asksFor(call) ? { status: 422 } : undefined));
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  const [checks, repository] = await Promise.all([installations.checkRuns(CONNECTION, { branch: "main", etag: null }), installations.repository(CONNECTION)]);
  assert.ok("problem" in checks);
  assert.ok("repository" in repository);
  assert.deepEqual(github.to(MINT).map(asksFor), [
    { metadata: "read", actions: "read" },
    { metadata: "read", issues: "read", pull_requests: "read" },
  ]);
  assert.deepEqual(log(), [["github_app_request_failed", { step: "installation-runs-token", status: 422 }]]);
});

test("the repository's workflows come with their own names (#491)", async () => {
  const github = installedGithub(
    () => NOON,
    (call) => (new URL(call.url).pathname === `${READ}/actions/workflows` ? { body: { total_count: 2, workflows: [{ id: 70, name: "CI" }, { id: 71, name: "CodeQL" }] } } : undefined),
  );
  const names = await githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON }).workflowNames(CONNECTION);
  assert.deepEqual([...names], [["70", "CI"], ["71", "CodeQL"]]);
  assert.equal(new URL(github.to(`${READ}/actions/workflows`)[0].url).searchParams.get("per_page"), "100");
});

test("an import counts a repository's open and closed issues by the name it has now (#489)", async (t) => {
  const log = watchLog(t);
  const totals: Record<string, unknown> = { open: { total_count: 96 }, closed: { total_count: 231 } };
  const github = installedGithub(() => NOON, (call) => {
    const { pathname, searchParams } = new URL(call.url);
    return pathname === "/search/issues" ? { body: totals[/state:(\w+)$/.exec(searchParams.get("q") ?? "")![1]] } : undefined;
  });
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  assert.deepEqual(await installations.issueCounts(CONNECTION), { open: 96, closed: 231 });
  assert.deepEqual(
    github.to("/search/issues").map((call) => Object.fromEntries(new URL(call.url).searchParams)),
    ["open", "closed"].map((state) => ({ q: `repo:acme/secret-plans is:issue state:${state}`, per_page: "1" })),
  );

  totals.closed = {};
  assert.deepEqual(await installations.issueCounts(CONNECTION), { problem: "unavailable" });
  const limited = installedGithub(() => NOON, (call) => (call.url.includes("/search/") ? { status: 403, headers: { "x-ratelimit-remaining": "0" } } : undefined));
  assert.deepEqual(await githubInstallations(SETTINGS, { fetch: limited.fetch, now: () => NOON }).issueCounts(CONNECTION), { problem: "rate-limited" });
  const gone = installedGithub(() => NOON, (call) => (new URL(call.url).pathname === READ ? { status: 404 } : undefined));
  assert.deepEqual(await githubInstallations(SETTINGS, { fetch: gone.fetch, now: () => NOON }).issueCounts(CONNECTION), { problem: "not-included" });
  assert.equal(gone.to("/search/issues").length, 0);
  assert.deepEqual(log(), []);
});

test("an import reads the issues a page at a time, each from where the one before it ended (#489)", async () => {
  const issue = (number: number) => ({ number, title: `Issue ${number}`, state: "open", created_at: "2026-12-01T09:00:00Z", updated_at: "2026-12-02T09:00:00Z" });
  const pages: Record<string, Answer> = {
    first: {
      body: [issue(1), { ...issue(2), pull_request: {} }, { ...issue(3), created_at: null }, { title: "No number" }],
      // As GitHub gives them: the page before, then the next one, whose address isn't always the one that was asked for.
      headers: { link: '<https://api.github.com/repositories/9001/issues?state=all&per_page=100&page=1&before=x>; rel="prev", <https://elsewhere.example/steal?state=all&per_page=100&page=2&after=Y3Vyc29y%3D%3D>; rel="next"' },
    },
    "Y3Vyc29y==": { body: [{ ...issue(4), state: "closed", closed_at: "2026-12-03T09:00:00Z" }], headers: { link: '<https://api.github.com/repositories/9001/issues?page=1&before=y>; rel="prev"' } },
  };
  const github = installedGithub(() => NOON, (call) => {
    const { pathname, searchParams } = new URL(call.url);
    return pathname === `${READ}/issues` ? pages[searchParams.get("after") ?? "first"] : undefined;
  });
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });

  const first = await installations.issuePage(CONNECTION, { repo: "acme/secret-plans", scope: "all", position: null });
  assert.ok("records" in first);
  assert.deepEqual(first.records.map((record) => [record.number, record.title, record.state]), [[1, "Issue 1", "OPEN"]]);
  assert.deepEqual(first.unreadable, [3, null]);
  assert.equal(first.next, "after=Y3Vyc29y%3D%3D&page=2");

  const last = await installations.issuePage(CONNECTION, { repo: "acme/secret-plans", scope: "all", position: first.next });
  assert.ok("records" in last);
  assert.deepEqual(last.records.map((record) => [record.number, record.state]), [[4, "CLOSED"]]);
  assert.equal(last.next, null);

  const asked = github.to(`${READ}/issues`).map((call) => new URL(call.url));
  assert.ok(asked.every((url) => url.origin === "https://api.github.com"), "the token goes to GitHub only");
  const query = { state: "all", sort: "created", direction: "asc", per_page: "100" };
  assert.deepEqual(asked.map((url) => Object.fromEntries(url.searchParams)), [query, { ...query, after: "Y3Vyc29y==", page: "2" }]);
});

const ISSUES = `${READ}/issues`;
const LABELS = `${READ}/labels`;
const DRAFT = { title: "Dark mode", body: "Everywhere.\n\nFrom AI Multi: [AM-142](https://app.example.test/t/142)", labels: ["Bug"], assignees: ["mona"] };
const OPENED = {
  number: 7,
  title: "Dark mode",
  body: DRAFT.body,
  state: "open",
  html_url: "https://github.com/acme/secret-plans/issues/7",
  user: { login: "ai-multi[bot]" },
  labels: [{ name: "Bug" }],
  assignees: [{ login: "mona" }],
  created_at: "2026-12-21T12:00:00Z",
  updated_at: "2026-12-21T12:00:00Z",
  closed_at: null,
};

test("a task's issue is opened with a token of its own, the only one that may write (#490)", async (t) => {
  const log = watchLog(t);
  const github = installedGithub(() => NOON, (call) => (call.method === "POST" && new URL(call.url).pathname === ISSUES ? { status: 201, body: OPENED } : undefined));
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });
  await installations.repository(CONNECTION);

  const answer = await installations.openIssue(CONNECTION, DRAFT, "acme/secret-plans");
  assert.ok("record" in answer);
  const { kind, number, title, state, author, issue } = answer.record;
  assert.deepEqual({ kind, number, title, state, author }, { kind: "ISSUE", number: 7, title: "Dark mode", state: "OPEN", author: "ai-multi[bot]" });
  assert.deepEqual(issue, { openedAt: new Date("2026-12-21T12:00:00Z"), body: DRAFT.body, labels: ["Bug"], assignees: ["mona"] });

  const [asked, ...others] = github.to(ISSUES);
  assert.deepEqual(others, []);
  assert.equal(asked.method, "POST");
  assert.deepEqual(JSON.parse(asked.body), DRAFT);
  assert.equal(asked.headers.get("content-type"), "application/json");
  assert.equal(asked.cache, "no-store");

  // Reading goes on with the token that can't write, and the other one serves the next issue too.
  await installations.repository(CONNECTION);
  await installations.openIssue(CONNECTION, DRAFT, "acme/secret-plans");
  assert.deepEqual(
    github.to(MINT).map((call) => (JSON.parse(call.body) as { permissions: unknown }).permissions),
    [
      { metadata: "read", issues: "read", pull_requests: "read" },
      { metadata: "read", issues: "write" },
    ],
  );
  const tokens = (path: string) => github.to(path).map((call) => call.headers.get("authorization"));
  assert.deepEqual(tokens(READ), ["Bearer ghs_token-1", "Bearer ghs_token-1"]);
  assert.deepEqual(tokens(ISSUES), ["Bearer ghs_token-2", "Bearer ghs_token-2"]);
  assert.deepEqual(log(), []);
});

test("a task's labels are looked up in the repository, and only those it has are for the issue (#490)", async () => {
  const page = (labels: unknown[], next?: string): Answer => ({ body: labels, headers: next ? { link: `<https://api.github.com${LABELS}?per_page=100&${next}>; rel="next"` } : undefined });
  const long = "A label GitHub takes, too long for AI Multi";
  assert.ok(long.length > LABEL_NAME_MAX);
  const pages: Record<string, Answer> = {
    1: page([{ name: "bug" }, { name: "Help  Wanted" }, { name: null }, null], "page=2"),
    2: page([{ name: long }], "page=3"),
    3: page([{ name: "never read" }]),
  };
  const github = installedGithub(() => NOON, (call) => {
    const { pathname, searchParams } = new URL(call.url);
    return pathname === LABELS ? pages[searchParams.get("page") ?? "1"] : undefined;
  });
  const installations = githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON });

  // By GitHub's names for them, whatever the case, the spaces and what a long name lost when it came from there.
  assert.deepEqual(await installations.issueLabels(CONNECTION, ["BUG", "help wanted", long.slice(0, LABEL_NAME_MAX)]), { labels: ["bug", "Help  Wanted", long] });
  assert.equal(github.to(LABELS).length, 2, "none is left to look for");
  assert.deepEqual(await installations.issueLabels(CONNECTION, ["Design"]), { labels: [] });
  assert.equal(github.to(LABELS).length, 5);
  assert.equal(github.to(MINT).length, 1, "with the token that opens the issue");

  // A task without labels asks nothing.
  assert.deepEqual(await installations.issueLabels(CONNECTION, []), { labels: [] });
  assert.equal(github.to(LABELS).length, 5);

  // A repository with more labels than anyone can read through is read for ten pages.
  const endless = installedGithub(() => NOON, (call) => (new URL(call.url).pathname === LABELS ? page([{ name: "bug" }], "page=2") : undefined));
  assert.deepEqual(await githubInstallations(SETTINGS, { fetch: endless.fetch, now: () => NOON }).issueLabels(CONNECTION, ["Bug", "Design"]), { labels: ["bug"] });
  assert.equal(endless.to(LABELS).length, 10);

  const limited = installedGithub(() => NOON, (call) => (new URL(call.url).pathname === LABELS ? { status: 429 } : undefined));
  assert.deepEqual(await githubInstallations(SETTINGS, { fetch: limited.fetch, now: () => NOON }).issueLabels(CONNECTION, ["Bug"]), { problem: "rate-limited" });
});

test("an issue that its assignee can't have is opened for nobody (#490)", async (t) => {
  const log = watchLog(t);
  const github = installedGithub(() => NOON, (call) => {
    if (call.method !== "POST" || new URL(call.url).pathname !== ISSUES) return undefined;
    return (JSON.parse(call.body) as typeof DRAFT).assignees.length > 0 ? { status: 422, body: { message: "Validation Failed" } } : { status: 201, body: { ...OPENED, assignees: [] } };
  });
  const answer = await githubInstallations(SETTINGS, { fetch: github.fetch, now: () => NOON }).openIssue(CONNECTION, DRAFT, "acme/secret-plans");
  assert.ok("record" in answer);
  assert.deepEqual(answer.record.issue?.assignees, []);
  assert.deepEqual(github.to(ISSUES).map((call) => JSON.parse(call.body)), [DRAFT, { ...DRAFT, assignees: [] }]);
  assert.deepEqual(log(), []);
});

test("when GitHub opens no issue, the reason says so, and nobody is told to try again when it may have (#490)", async (t) => {
  const log = watchLog(t);
  /** What becomes of an issue that GitHub answers with `answer`, and how many times it was asked. */
  const withIssue = async (answer: Answer | (() => Promise<Response>)) => {
    const github = installedGithub(() => NOON, (call) => (typeof answer !== "function" && new URL(call.url).pathname === ISSUES ? answer : undefined));
    let asked = 0;
    const fetch = (async (input: string, init?: RequestInit) => {
      if (new URL(input).pathname !== ISSUES) return github.fetch(input, init);
      asked += 1;
      return typeof answer === "function" ? answer() : github.fetch(input, init);
    }) as typeof globalThis.fetch;
    const result = await githubInstallations(SETTINGS, { fetch, now: () => NOON, wait: async () => undefined }).openIssue(CONNECTION, { ...DRAFT, assignees: [] }, "acme/secret-plans");
    return ["problem" in result ? result.problem : "opened", asked];
  };

  // GitHub did nothing.
  assert.deepEqual(await withIssue({ status: 404 }), ["not-included", 1]);
  assert.deepEqual(await withIssue({ status: 410, body: { message: "Issues has been disabled in this repository." } }), ["issues-off", 1]);
  assert.deepEqual(await withIssue({ status: 429 }), ["rate-limited", 1]);
  assert.deepEqual(await withIssue({ status: 403, headers: { "retry-after": "60" } }), ["rate-limited", 1]);
  // Its limit on new content says so only in words.
  assert.deepEqual(await withIssue({ status: 403, body: { message: "You have exceeded a secondary rate limit and have been temporarily blocked from content creation." } }), ["rate-limited", 1]);
  // A refused token is replaced, as for reading: the refused request did nothing.
  assert.deepEqual(await withIssue({ status: 403, body: { message: "Repository was archived so is read-only." } }), ["refused", 3]);
  assert.deepEqual(await withIssue({ status: 403 }), ["refused", 3]);
  assert.deepEqual(log(), [], "none of these is this server's fault");
  assert.deepEqual(await withIssue({ status: 401 }), ["unavailable", 3]);
  assert.deepEqual(await withIssue({ status: 422, body: { message: "Validation Failed" } }), ["rejected", 1]);

  // It may have opened the issue, so it's never asked again.
  assert.deepEqual(await withIssue({ status: 502 }), ["unconfirmed", 1]);
  assert.deepEqual(await withIssue({ status: 201, body: { message: "Thanks!" } }), ["unconfirmed", 1]);
  assert.deepEqual(await withIssue(async () => new Response("<html>", { status: 201 })), ["unconfirmed", 1]);
  assert.deepEqual(await withIssue(() => Promise.reject(new TypeError("fetch failed"))), ["unconfirmed", 1]);
  assert.deepEqual(
    log().map(([event, details]) => [event, details]),
    [
      ["github_app_request_failed", { step: "installation-write", status: 401 }],
      ["github_app_request_failed", { step: "installation-write", status: 422 }],
      ["github_app_request_failed", { step: "installation-write", status: 502 }],
      ["github_app_request_failed", { step: "installation-write", error: "SyntaxError" }],
      ["github_app_request_failed", { step: "installation-write", error: "TypeError" }],
    ],
  );

  // Without a token, nothing was sent.
  const uninstalled = installedGithub(() => NOON, (call) => (new URL(call.url).pathname === MINT ? { status: 404 } : undefined));
  assert.deepEqual(await githubInstallations(SETTINGS, { fetch: uninstalled.fetch, now: () => NOON }).openIssue(CONNECTION, DRAFT, "acme/secret-plans"), { problem: "uninstalled" });
  const offline = githubInstallations(SETTINGS, { fetch: async () => Promise.reject(new TypeError("fetch failed")) });
  assert.deepEqual(await offline.openIssue(CONNECTION, DRAFT, "acme/secret-plans"), { problem: "unavailable" });
});

test("GitHub's two pages are asked for with PKCE and a state", () => {
  const account = new URL(githubAccountUrl(SETTINGS, { redirectUri: "https://app.example.test/api/github/callback", state: "s-1", codeVerifier: "v-1" }));
  assert.equal(account.origin + account.pathname, "https://github.com/login/oauth/authorize");
  assert.deepEqual(Object.fromEntries(account.searchParams), {
    client_id: "Iv23liTestClient",
    redirect_uri: "https://app.example.test/api/github/callback",
    state: "s-1",
    code_challenge: createHash("sha256").update("v-1").digest("base64url"),
    code_challenge_method: "S256",
  });
  assert.equal(githubInstallUrl(SETTINGS, "s 2"), "https://github.com/apps/ai-multi/installations/new?state=s+2");
});

const EXCHANGE = { code: "the-code", redirectUri: "https://app.example.test/api/github/callback", codeVerifier: "v-1" };

type Installations = Record<string, { suspended?: boolean; status?: number; repositories: { id: number; full_name: string; private?: boolean }[] }>;

/** GitHub's answer to a code: a token for eight hours. */
const TOKEN = { access_token: "ghu_person", token_type: "bearer", scope: "", expires_in: 28_800, refresh_token: "ghr_person", refresh_token_expires_in: 15_897_600 };
/** The same from an App that turned expiring tokens off. */
const ENDLESS_TOKEN = { access_token: "ghu_person", token_type: "bearer", scope: "" };

/** A GitHub where the person (@mona) can reach the given installations; `overrides` answers first. */
function personsGithub(installations: Installations, overrides: (call: Call) => Answer | undefined = () => undefined) {
  return fakeFetch((call) => {
    const url = new URL(call.url);
    const override = overrides(call);
    if (override) return override;
    if (url.pathname === "/login/oauth/access_token") return { body: TOKEN };
    if (url.pathname === "/user") return { body: { login: "mona", id: 7 } };
    if (url.pathname === "/user/installations") {
      return { body: { installations: Object.entries(installations).map(([id, { suspended }]) => ({ id: Number(id), suspended_at: suspended ? "2026-12-01T00:00:00Z" : null })) } };
    }
    if (url.pathname === "/applications/Iv23liTestClient/token") return { status: 204 };
    const found = /^\/user\/installations\/(\d+)\/repositories$/.exec(url.pathname);
    const installation = found ? installations[found[1]] : undefined;
    if (!installation) return { status: 404 };
    if (installation.status) return { status: installation.status };
    const page = Number(url.searchParams.get("page"));
    return { body: { total_count: installation.repositories.length, repositories: installation.repositories.slice((page - 1) * 100, page * 100) } };
  });
}

async function confirmed(github: { fetch: typeof globalThis.fetch }) {
  const account = await confirmGithubAccount(SETTINGS, EXCHANGE, { fetch: github.fetch });
  assert.ok(!("problem" in account), JSON.stringify(account));
  return account;
}

test("the person's account says who they are and what they can connect", async () => {
  const many = Array.from({ length: 150 }, (_, index) => ({ id: 2000 + index, full_name: `acme/repo-${String(index).padStart(3, "0")}`, private: true }));
  const github = personsGithub({
    "501": { repositories: many },
    "502": { repositories: [{ id: 1, full_name: "Mona/zine" }, { id: 2, full_name: "mona/Atlas", private: false }] },
    "503": { suspended: true, repositories: [{ id: 3, full_name: "old/suspended" }] },
    // An organization behind its own single sign-on.
    "504": { status: 403, repositories: [] },
  });
  const account = await confirmed(github);
  assert.equal(account.username, "mona");
  assert.equal(account.installed, true);
  assert.equal(account.truncated, false);
  assert.equal(account.repositories.length, 152, "both pages of the first installation, and the second one's");
  assert.deepEqual(account.repositories[0], { id: "2000", name: "acme/repo-000", private: true, installationId: "501" });
  assert.deepEqual(account.repositories.slice(-2).map(({ name, private: isPrivate, installationId }) => [name, isPrivate, installationId]), [
    ["mona/Atlas", false, "502"],
    ["Mona/zine", false, "502"],
  ]);

  const [exchange] = github.to("/login/oauth/access_token");
  assert.equal(new URL(exchange.url).origin, "https://github.com");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.body)), {
    client_id: "Iv23liTestClient",
    client_secret: "test-client-secret",
    code: "the-code",
    redirect_uri: "https://app.example.test/api/github/callback",
    code_verifier: "v-1",
  });
  assert.ok(github.calls.every((call) => call.cache === "no-store"));
});

test("a token that ends by itself keeps the person's authorization, and one that wouldn't is given back (#863)", async (t) => {
  // Revoking the last token ends the authorization too, and GitHub would ask for it on every trip.
  const expiring = personsGithub({ "501": { repositories: [] } });
  await confirmed(expiring);
  assert.deepEqual(expiring.to("/applications/Iv23liTestClient/token"), []);

  const giveEndless = (call: Call) => (call.url.endsWith("/access_token") ? { body: ENDLESS_TOKEN } : undefined);
  const endless = personsGithub({ "501": { repositories: [] } }, giveEndless);
  await confirmed(endless);
  const last = endless.calls.at(-1)!;
  assert.equal(`${last.method} ${last.url}`, "DELETE https://api.github.com/applications/Iv23liTestClient/token");
  assert.equal(last.headers.get("authorization"), `Basic ${Buffer.from("Iv23liTestClient:test-client-secret").toString("base64")}`);
  assert.deepEqual(JSON.parse(last.body), { access_token: "ghu_person" });

  // It goes back even when GitHub stops answering halfway, and failing to give it back changes nothing for the person.
  const log = watchLog(t);
  const broken = personsGithub({ "501": { status: 502, repositories: [] } }, giveEndless);
  assert.deepEqual(await confirmGithubAccount(SETTINGS, EXCHANGE, { fetch: broken.fetch }), { problem: "unavailable" });
  assert.equal(broken.calls.at(-1)?.method, "DELETE");
  const kept = personsGithub({}, (call) => (call.method === "DELETE" ? { status: 500 } : giveEndless(call)));
  assert.equal((await confirmed(kept)).username, "mona");
  assert.deepEqual(log(), [
    ["github_app_request_failed", { step: "person-read", status: 502 }],
    ["github_app_request_failed", { step: "person-token-revoke", status: 500 }],
  ]);
});

test("an account the app isn't installed for has nothing to connect yet", async () => {
  const nowhere: Installations[] = [{}, { "503": { suspended: true, repositories: [{ id: 3, full_name: "old/suspended" }] } }];
  for (const installations of nowhere) {
    const account = await confirmed(personsGithub(installations));
    assert.deepEqual(account, { username: "mona", installed: false, repositories: [], truncated: false });
  }
});

test("the picker's list stops at a thousand repositories, and says so", async () => {
  const repositories = Array.from({ length: 1234 }, (_, index) => ({ id: index + 1, full_name: `big/repo-${index}` }));
  const github = personsGithub({ "501": { repositories } });
  const account = await confirmed(github);
  assert.equal(account.repositories.length, 1000);
  assert.equal(account.truncated, true);
  assert.equal(github.to("/user/installations/501/repositories").length, 10);

  const exactly = await confirmed(personsGithub({ "501": { repositories: repositories.slice(0, 1000) } }));
  assert.equal(exactly.repositories.length, 1000);
  assert.equal(exactly.truncated, false);
});

test("when GitHub confirms nobody, its reason says what the person can do and the log names it", async (t) => {
  const log = watchLog(t);
  // GitHub refuses a code with a 200 and one of these errors.
  const refusals: [answer: Answer, problem: GithubAccountProblem, error?: string][] = [
    [{ body: { error: "bad_verification_code" } }, "stale-code", "bad_verification_code"],
    [{ body: { error: "unverified_user_email" } }, "unverified", "unverified_user_email"],
    [{ body: { error: "incorrect_client_credentials" } }, "settings", "incorrect_client_credentials"],
    [{ body: { error: "redirect_uri_mismatch" } }, "settings", "redirect_uri_mismatch"],
    [{ body: { error: "something_new" } }, "failed", "something_new"],
    // Whatever else an answer holds stays out of the log.
    [{ body: { error: "The code the-code was refused" } }, "failed"],
    [{ status: 404 }, "failed"],
    [{ status: 503 }, "unavailable"],
  ];
  for (const [answer, problem] of refusals) {
    const github = personsGithub({}, (call) => (call.url.endsWith("/access_token") ? answer : undefined));
    assert.deepEqual(await confirmGithubAccount(SETTINGS, EXCHANGE, { fetch: github.fetch }), { problem }, JSON.stringify(answer));
    assert.equal(github.calls.length, 1);
  }
  assert.deepEqual(await confirmGithubAccount(SETTINGS, EXCHANGE, { fetch: async () => Promise.reject(new TypeError("fetch failed")) }), { problem: "unavailable" });
  assert.deepEqual(log(), [
    ...refusals.map(([{ status = 200 }, , error]) => ["github_app_request_failed", { step: "person-token", status, ...(error && { error }) }]),
    ["github_app_request_failed", { step: "person", error: "TypeError" }],
  ]);
});
