// The website's API routes that the Android app uses too (#786): the list, what a request with the app's token goes through
// before one of them runs, and that the routes' files, the README and the list say the same.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { AuthUser } from "../auth";
import { mintAccessToken } from "../mcp/access-token";
import type { GrantCheckDb } from "../mcp/grants";
import { READ_ONLY_MESSAGE } from "./access";
import { MOBILE_API_PATH } from "./app";
import { apiUser, appCaller } from "./app-caller";
import { answerWebsiteRequest, APP_ROUTES, type AppRoute } from "./website-api-core";

const SECRET = "test-secret-that-is-long-enough-0123456789";
const ORIGIN = "https://ai-multi.example";
const ENV: Record<string, string> = { MOBILE_APP_ENABLED: "true", MCP_ENABLED: "true", MCP_TOKEN_SECRET: SECRET, APP_BASE_URL: ORIGIN };
const NOW = new Date("2027-01-01T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

const ROUTES = Object.keys(APP_ROUTES) as AppRoute[];
/** Each route and method on the list. */
const OPEN = ROUTES.flatMap((route) => APP_ROUTES[route].map((method) => ({ route, method: method as string })));
const IMPORT: AppRoute = "projects/[id]/github/import";

function token({ resource = `${ORIGIN}${MOBILE_API_PATH}`, scopes = ["read", "write"], secret = SECRET, now = NOW } = {}) {
  return mintAccessToken({ userId: "phone-person", grantId: "grant-1", clientId: "aim_ci_phone", scopes, resource }, { secret, now });
}

/** Whoever is signed in in the browser that a request's cookie comes from. */
const COOKIE_USER: AuthUser = { id: "browser-person", name: "Ben", email: "ben@example.com", isGuest: false, emailVerifiedAt: NOW };

type Options = { scopes?: string[]; revoked?: boolean; env?: Record<string, string>; status?: number };

/**
 * Sends a request, always with a valid cookie too, to a route that answers with who it acts for, or 401. Gives the answer,
 * whether the route ran, how often the database was asked about the grant, and whose open pages were told.
 */
async function send(route: AppRoute, method: string, authorization: string | null, { scopes = ["read", "write"], revoked = false, env = ENV, status = 200 }: Options = {}) {
  const request = new Request(`${ORIGIN}/api/${route}`, { method, headers: { cookie: "ai_multi_task_session=valid", ...(authorization === null ? {} : { authorization }) } });
  const seen = { ran: 0, grantReads: 0, told: [] as string[] };
  const db = {
    mcpGrant: {
      findUnique: async () => {
        seen.grantReads += 1;
        return {
          userId: "phone-person",
          clientName: "AI Multi for Android",
          scopes,
          revokedAt: revoked ? NOW : null,
          lastUsedAt: NOW,
          user: { isGuest: false, emailVerifiedAt: NOW, timeZone: "Europe/Madrid", name: "Ana", email: "ana@example.com" },
        };
      },
      updateMany: async () => ({ count: 1 }),
    },
  } as unknown as GrantCheckDb;
  const handle = async () => {
    seen.ran += 1;
    const user = await apiUser(request.headers, async () => COOKIE_USER);
    return user ? Response.json({ id: user.id, via: user.via ?? null, timeZone: appCaller()?.timeZone ?? null }, { status }) : Response.json({ error: "Authentication required" }, { status: 401 });
  };
  const response = await answerWebsiteRequest(route, request, handle, { env, db, now: NOW, tellOwnPages: (userId) => seen.told.push(userId) });
  return { ...seen, status: response.status, cache: response.headers.get("cache-control"), challenge: response.headers.get("www-authenticate"), text: await response.text() };
}

test("a browser's request goes straight to the route", async () => {
  for (const { route, method } of OPEN) {
    const answer = await send(route, method, null);
    assert.deepEqual(answer, { ran: 1, grantReads: 0, told: [], status: 200, cache: null, challenge: null, text: '{"id":"browser-person","via":null,"timeZone":null}' }, `${method} ${route}`);
  }
});

test("the app's token opens every route on the list, for the person whose phone it is, and nothing keeps the answer", async () => {
  for (const { route, method } of OPEN) {
    const answer = await send(route, method, `Bearer ${token()}`);
    assert.equal(answer.status, 200, `${method} ${route}`);
    assert.equal(answer.ran, 1);
    assert.deepEqual(JSON.parse(answer.text), { id: "phone-person", via: "AI Multi for Android", timeZone: "Europe/Madrid" });
    assert.equal(answer.cache, "no-store");
  }
});

test("a token that may only read gets 403 on everything that changes data, before the route runs", async () => {
  const reader = { scopes: ["read"] };
  for (const { route, method } of OPEN) {
    const answer = await send(route, method, `Bearer ${token(reader)}`, reader);
    if (method === "GET") {
      assert.equal(answer.status, 200, `${method} ${route}`);
      continue;
    }
    assert.deepEqual(answer, { ran: 0, grantReads: 1, told: [], status: 403, cache: "no-store", challenge: null, text: JSON.stringify({ error: READ_ONLY_MESSAGE }) }, `${method} ${route}`);
  }
  // Next.js answers HEAD with the route's GET, so it only reads.
  assert.equal((await send("goals", "HEAD", `Bearer ${token(reader)}`, reader)).status, 200);
});

test("a token that doesn't work gets 401, and the route never runs, though the request has a valid cookie", async () => {
  const broken: [string, string, Options?][] = [
    ["no token", "Bearer"],
    ["not a token", "Bearer nonsense"],
    ["two words", `Bearer ${token()} more`],
    ["signed with another secret", `Bearer ${token({ secret: `${SECRET}-other` })}`],
    ["changed", `Bearer ${token().slice(0, -2)}AA`],
    ["expired", `Bearer ${token({ now: new Date(NOW.getTime() - HOUR) })}`],
    ["an AI app's (MCP)", `Bearer ${token({ resource: `${ORIGIN}/api/mcp` })}`],
    ["another server's", `Bearer ${token({ resource: `https://preview.example${MOBILE_API_PATH}` })}`],
    ["a phone that was disconnected", `Bearer ${token()}`, { revoked: true }],
    ["more than the person allowed", `Bearer ${token()}`, { scopes: ["read"] }],
  ];
  for (const [what, authorization, options] of broken) {
    for (const method of ["GET", "POST"]) {
      const answer = await send("goals", method, authorization, options);
      assert.equal(answer.status, 401, `${what}, ${method}`);
      assert.equal(answer.ran, 0, what);
      assert.match(answer.challenge ?? "", /^Bearer /, what);
      assert.equal(answer.cache, "no-store", what);
      assert.deepEqual(answer.told, [], what);
    }
  }
});

test("while the app's switch is off, its token opens nothing: 404, with no body, as its own API answers", async () => {
  const off = await send("goals", "GET", `Bearer ${token()}`, { env: { MCP_ENABLED: "true", MCP_TOKEN_SECRET: SECRET, APP_BASE_URL: ORIGIN } });
  assert.deepEqual([off.status, off.text, off.ran, off.grantReads], [404, "", 0, 0]);
  // The website works as before.
  assert.equal((await send("goals", "GET", null, { env: {} })).status, 200);
});

test("a method that isn't on the list stays closed to the app, also on a route that has others", async () => {
  for (const method of ["PATCH", "DELETE"]) {
    const answer = await send("tasks/[id]", method, `Bearer ${token()}`);
    assert.deepEqual([answer.status, answer.grantReads, answer.told], [401, 0, []], method);
    assert.equal(JSON.parse(answer.text).error, "Authentication required");
  }
  // The cookie works there, as before.
  assert.equal((await send("tasks/[id]", "PATCH", null)).status, 200);
});

test("the person's own open pages hear of what they changed on the phone (#744), and of nothing else", async () => {
  for (const { route, method } of OPEN) {
    const { told } = await send(route, method, `Bearer ${token()}`);
    // An import tells everyone once, at its end.
    assert.deepEqual(told, method === "GET" || route === IMPORT ? [] : ["phone-person"], `${method} ${route}`);
  }
  assert.deepEqual((await send("goals", "POST", `Bearer ${token()}`, { status: 201 })).told, ["phone-person"]);
  assert.deepEqual((await send("goals", "POST", `Bearer ${token()}`, { status: 400 })).told, [], "refused: nothing changed");
});

const API_DIR = path.join(process.cwd(), "src/app/api");
/** A handler that's open to the app, as openToApp is used: its method, and the route it says it is. */
const OPENED = /^export const ([A-Z]+) = openToApp\("([^"]+)", async \(/gm;

/** Every route of the API: its folder and source. */
const sources = readdirSync(API_DIR, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => file.endsWith("/route.ts"))
  .map((file) => ({ route: file.slice(0, -"/route.ts".length), source: readFileSync(path.join(API_DIR, file), "utf8") }));

test("a route is open to the app only when it's on the list, with the methods the list has", () => {
  const opened: Record<string, string[]> = {};
  for (const { route, source } of sources) {
    const handlers = [...source.matchAll(OPENED)];
    assert.equal(source.split("openToApp(").length - 1, handlers.length, `${route}: every handler is opened the same way`);
    for (const [, method, name] of handlers) {
      assert.equal(name, route, `${route}: ${method} says it's another route`);
      (opened[route] ??= []).push(method);
    }
  }
  const sorted = (routes: Record<string, readonly string[]>) => Object.fromEntries(Object.entries(routes).map(([route, methods]) => [route, [...methods].sort()] as const).sort());
  assert.deepEqual(sorted(opened), sorted(APP_ROUTES), "Wrap each handler of a route on the list, and no other (docs/conventions.md, the Android app).");
});

test("passwords, sign-in, connected apps, billing and scheduled jobs are never open to the app", () => {
  // The app's own routes check its token themselves, and the AI apps' (MCP) theirs.
  const never = /(?:^|[/-])(?:auth|oauth|google|passwords?|log-?in|logout|sign-?(?:in|up)|username|email|connected-apps|billing|payments?|checkout|stripe|cron|mcp|mobile|tokens?|backups?)(?:$|[/-])/;
  for (const route of ROUTES) assert.doesNotMatch(route, never);
  // What the words above are there to catch, as far as it exists today.
  for (const route of ["auth/login", "auth/reset-password", "oauth/authorize", "oauth/token", "connected-apps/[id]", "cron/backup", "mcp", "mobile/sync"]) assert.match(route, never);
  for (const folder of ["auth", "oauth", "connected-apps", "cron", "mcp", "mobile"]) assert.ok(existsSync(path.join(API_DIR, folder)), folder);
  // Nor is what picks the account's name to sign in with, or the browser's own push messages and live updates.
  for (const route of ["account", "push", "realtime/token"]) assert.ok(!(route in APP_ROUTES), route);
});

test("a new route is closed to the app: it asks requireApiUser(), which its token never passes until the route is opened", () => {
  // These never do: sign-in, scheduled jobs, and the API of the app and of AI apps, which check their tokens themselves.
  const others = /^(?:auth|oauth|cron|mcp|mobile)(?:\/|$)/;
  // agentAccount() (src/lib/ai/chat-history.ts) asks it for the assistant's routes.
  const asks = /\b(?:requireApiUser|agentAccount)\(/;
  const missing = sources.filter(({ route, source }) => !others.test(route) && !asks.test(source)).map(({ route }) => route);
  assert.deepEqual(missing.sort(), [
    // A link that says by itself what it opens: a file for ten minutes, and a calendar.
    "attachments/[id]/file",
    "calendar/[file]",
    // GitHub's own way back to the browser that left for it, whose cookie says so.
    "github/callback",
    "github/setup",
  ]);
});

test("what an open route records says that it was made with the app: Activity, and a task's history", () => {
  for (const { route, source } of sources) {
    if (!(route in APP_ROUTES)) continue;
    // `user` is who asks, with the app's name when it's the app (ApiUser): a copy of some of its fields would lose that.
    assert.doesNotMatch(source, /\brecordTask(?:Changes|Created)\([^;]*\bid: user\.id/, `${route}: hand on \`user\` whole`);
    assert.doesNotMatch(source, /\bmessage: `[^`]*(?:Created|Updated|Completed|Deleted|Restored)/, `${route}: activityText() names the app in Activity`);
  }
});

test("the README's list of the open routes is the code's", () => {
  const readme = readFileSync(path.join(process.cwd(), "README.md"), "utf8").replaceAll("\r\n", "\n");
  const start = readme.indexOf("- **The website's own API** (#786)");
  assert.ok(start > readme.indexOf("\n## The Android app\n"), "in the section on the Android app");
  const section = readme.slice(start, readme.indexOf("\n## ", start)).split(/\n- /)[0].replace(/\s+/g, " ");
  const listed = [...section.matchAll(/`((?:(?:GET|POST|PUT|PATCH|DELETE)(?:, )?)+) \/api\/([^`\s]+)`/g)].map(([, methods, route]) => `${methods} ${route.replaceAll("{", "[").replaceAll("}", "]")}`);
  assert.deepEqual(listed.sort(), ROUTES.map((route) => `${APP_ROUTES[route].join(", ")} ${route}`).sort());
});
