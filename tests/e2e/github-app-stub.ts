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
 * went: what each token was asked for, and whether the person's was given back.
 */
type Repository = { id: number; name: string; private: boolean; pulls: string[]; issues: string[] };
type Account = {
  login: string;
  /** Clicked Authorize once; GitHub doesn't ask again. */
  authorized: boolean;
  /** An organization's member, who can only ask its owners to install an app. */
  needsApproval: boolean;
  repositories: Repository[];
  installation: { id: number; repositories: number[]; suspended: boolean } | null;
  /** The person's tokens that still work. */
  personTokens: string[];
  /** What each installation token was asked for. */
  installationTokens: { repository_ids: number[]; permissions: Record<string, string> }[];
};
type AccountOptions = {
  repositories: { name: string; private?: boolean; pulls?: string[]; issues?: string[] }[];
  /** Repositories the app can open already, by name. */
  installed?: string[];
  authorized?: boolean;
  needsApproval?: boolean;
};
type Grant = { login: string; redirectUri: string; challenge: string };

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
const installationTokens = new Map<string, { installation: number; repository: number }>();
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

const apiRepository = ({ id, name, private: isPrivate, issues, pulls }: Repository) => ({
  id,
  full_name: name,
  html_url: `https://github.com/${name}`,
  private: isPrivate,
  description: "What we're building",
  stargazers_count: 3,
  forks_count: 1,
  open_issues_count: issues.length + pulls.length,
});

const apiItems = (name: string, titles: string[], first: number, kind: "pull" | "issues") =>
  titles.map((title, index) => ({
    number: first + index,
    title,
    html_url: `https://github.com/${name}/${kind}/${first + index}`,
    user: { login: "mona" },
    updated_at: "2026-10-20T15:00:00Z",
    ...(kind === "pull" ? { pull_request: {} } : {}),
  }));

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
      const made = repositories.map(({ name, private: isPrivate = false, pulls = [], issues = [] }) => ({ id: (lastId += 1), name, private: isPrivate, pulls, issues }));
      accounts.set(testLogin, {
        login: testLogin,
        authorized,
        needsApproval,
        repositories: made,
        installation: installed
          ? { id: (lastId += 1), repositories: made.filter(({ name }) => installed.includes(name)).map(({ id }) => id), suspended: false }
          : null,
        personTokens: [],
        installationTokens: [],
      });
    }
    const account = accounts.get(testLogin);
    if (!account) return json(404, {});
    if (testAction === "uninstall") account.installation = null;
    if (testAction === "suspend" && account.installation) account.installation.suspended = true;
    return json(200, account);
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
    if (!visitor.authorized) return page("Authorize AI Multi", `<button>Authorize AI Multi</button> <button name="cancel">Cancel</button>`);
    const code = secret("code");
    codes.set(code, { login: visitor.login, redirectUri, challenge });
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
    const code = form.get("code") ?? "";
    const grant = codes.get(code);
    codes.delete(code);
    const valid =
      grant &&
      form.get("client_id") === E2E_GITHUB_APP.clientId &&
      form.get("client_secret") === E2E_GITHUB_APP.clientSecret &&
      form.get("redirect_uri") === grant.redirectUri &&
      createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === grant.challenge;
    // GitHub refuses with a 200.
    if (!valid) return json(200, { error: "bad_verification_code" });
    const token = secret("ghu");
    accounts.get(grant.login)?.personTokens.push(token);
    return json(200, { access_token: token, token_type: "bearer", scope: "" });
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
    for (const account of accounts.values()) account.personTokens = account.personTokens.filter((kept) => kept !== token);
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
    installationTokens.set(token, { installation: account.installation.id, repository });
    return json(201, { token, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  }
  if (bearer?.startsWith("ghs_")) {
    const grant = installationTokens.get(bearer);
    const account = grant && accountOf(grant.installation);
    // Uninstalling ends the installation's tokens at once.
    if (!grant || !account) return json(401, { message: "Bad credentials" });
    if (account.installation?.suspended) return json(403, { message: "This installation has been suspended" });
    const repository = account.repositories.find(({ id }) => id === grant.repository);
    if (!repository || !account.installation?.repositories.includes(repository.id)) return json(404, { message: "Not Found" });
    const pulls = apiItems(repository.name, repository.pulls, 21, "pull");
    if (url.pathname === "/installation/repositories") return json(200, { total_count: 1, repositories: [apiRepository(repository)] });
    if (url.pathname === `/repos/${repository.name}/pulls`) return json(200, pulls);
    if (url.pathname === `/repos/${repository.name}/issues`) return json(200, [...pulls, ...apiItems(repository.name, repository.issues, 1, "issues")]);
    return json(404, { message: "Not Found" });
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
    return (await response.json()) as Account;
  };
  const account = { ...options, repositories: repositories.map((repository) => ({ ...repository, name: full(repository.name) })), installed: installed?.map(full) };
  await ask("", { method: "PUT", body: JSON.stringify(account) });
  await context.addCookies([{ name: "github_login", value: login, url: stub }]);
  return { login, full, state: () => ask(), uninstall: () => ask("/uninstall", { method: "POST" }), suspend: () => ask("/suspend", { method: "POST" }) };
}
