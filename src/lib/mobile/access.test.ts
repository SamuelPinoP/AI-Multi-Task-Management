// Who a request to the Android app's API comes from (#687): its switch, the token's endpoint (RFC
// 8707) and the grant behind it, with a stand-in for the grants table that records every query.
import assert from "node:assert/strict";
import test from "node:test";
import { mintAccessToken } from "../mcp/access-token";
import type { GrantCheckDb } from "../mcp/grants";
import { authorizeMobileRequest, READ_ONLY_MESSAGE } from "./access";
import { isMobileAppConnection, isMobileAppEnabled, isMobileAppRedirect, MOBILE_API_PATH, MOBILE_APP_GRANTS } from "./app";

const SECRET = "test-secret-that-is-long-enough-0123456789";
const ORIGIN = "https://ai-multi.example";
const ENV = { MOBILE_APP_ENABLED: "true", MCP_TOKEN_SECRET: SECRET, APP_BASE_URL: ORIGIN };
const NOW = new Date("2026-12-20T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

type Grant = {
  userId: string;
  clientName: string;
  scopes: string[];
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  user: { isGuest: boolean; emailVerifiedAt: Date | null; timeZone: string | null; name: string | null; email: string };
};

const grant = (overrides: Partial<Grant> = {}): Grant => ({
  userId: "person",
  clientName: "AI Multi for Android",
  scopes: ["read", "write"],
  revokedAt: null,
  lastUsedAt: null,
  user: { isGuest: false, emailVerifiedAt: new Date("2026-11-01"), timeZone: "Europe/Madrid", name: "Ana", email: "ana@example.com" },
  ...overrides,
});

/** The grants table: one grant, or none, and every query recorded. */
function grantsTable(row: Grant | null) {
  const queries: string[] = [];
  const db = {
    mcpGrant: {
      findUnique: async () => {
        queries.push("findUnique");
        return row;
      },
      updateMany: async () => {
        queries.push("updateMany");
        return { count: 1 };
      },
    },
  } as unknown as GrantCheckDb;
  return { db, queries };
}

function token({ resource = `${ORIGIN}${MOBILE_API_PATH}`, scopes = ["read", "write"], now = NOW } = {}) {
  return mintAccessToken({ userId: "person", grantId: "grant-1", clientId: "aim_ci_phone", scopes, resource }, { secret: SECRET, now });
}

const request = (authorization?: string) =>
  new Request(`${ORIGIN}/api/mobile/sync`, { method: "POST", headers: authorization ? { authorization } : {} });

async function check(
  authorization: string | undefined,
  { env = ENV as Record<string, string>, row = grant() as Grant | null, now = NOW, scope = undefined as "read" | "write" | undefined } = {},
) {
  const table = grantsTable(row);
  return { access: await authorizeMobileRequest(request(authorization), { env, db: table.db, now, scope }), queries: table.queries };
}

test("the switch: only MOBILE_APP_ENABLED=\"true\" turns the app's sign-in and API on", async () => {
  assert.equal(isMobileAppEnabled({}), false);
  assert.equal(isMobileAppEnabled({ MOBILE_APP_ENABLED: "1" }), false);
  assert.equal(isMobileAppEnabled({ MOBILE_APP_ENABLED: " true " }), true);
  // Off, even with MCP on and a valid token: 404, before the database.
  const { access, queries } = await check(`Bearer ${token()}`, { env: { MCP_ENABLED: "true", MCP_TOKEN_SECRET: SECRET } });
  assert.ok(!access.ok);
  assert.equal(access.response.status, 404);
  // With no `error`, as an AI Multi without the app's API answers: the app's assistant reads a 404 with one as
  // "that chat is gone", and one without as "no assistant here" (#715).
  assert.equal(await access.response.text(), "");
  assert.deepEqual(queries, []);
});

test("a request that makes changes needs a token that may make them: 403, with words for the person, otherwise (#715)", async () => {
  const reader = { row: grant({ scopes: ["read"] }) };
  const refused = await check(`Bearer ${token({ scopes: ["read"] })}`, { ...reader, scope: "write" });
  assert.ok(!refused.access.ok);
  assert.equal(refused.access.response.status, 403);
  assert.deepEqual(await refused.access.response.json(), { error: READ_ONLY_MESSAGE });
  // Reading is all that anything else needs, such as asking the assistant.
  assert.ok((await check(`Bearer ${token({ scopes: ["read"] })}`, reader)).access.ok);
  assert.ok((await check(`Bearer ${token()}`, { scope: "write" })).access.ok);
});

test("switched on without a secret, it says sign-in isn't set up", async (t) => {
  t.mock.method(console, "error", () => {});
  const { access } = await check(`Bearer ${token()}`, { env: { MOBILE_APP_ENABLED: "true" } });
  assert.ok(!access.ok);
  assert.equal(access.response.status, 503);
});

test("a token for the app's API and a standing grant: the person, what the token allows, and who changes are made as", async () => {
  const { access, queries } = await check(`Bearer ${token()}`);
  assert.ok(access.ok);
  assert.deepEqual(access.caller, {
    userId: "person",
    grantId: "grant-1",
    clientId: "aim_ci_phone",
    scopes: ["read", "write"],
    timeZone: "Europe/Madrid",
    emailVerifiedAt: new Date("2026-11-01"),
    actor: { id: "person", name: "Ana", email: "ana@example.com", via: "AI Multi for Android" },
  });
  // Connected apps' "Last used" is marked, at most once an hour.
  assert.deepEqual(queries, ["findUnique", "updateMany"]);
  const recent = await check(`Bearer ${token()}`, { row: grant({ lastUsedAt: new Date(NOW.getTime() - HOUR / 2) }) });
  assert.deepEqual(recent.queries, ["findUnique"]);
});

test("without a token for this API: 401 with a Bearer challenge, and no database", async () => {
  const cases: Array<[string | undefined, string | null]> = [
    [undefined, null],
    [`Basic ${token()}`, null],
    ["Bearer not-a-token", "The access token isn't for this API."],
    // An AI app's token, bound to the MCP endpoint (#687).
    [`Bearer ${token({ resource: `${ORIGIN}/api/mcp` })}`, "The access token isn't for this API."],
    [`Bearer ${token({ resource: `https://elsewhere.example${MOBILE_API_PATH}` })}`, "The access token isn't for this API."],
    [`Bearer ${token({ now: new Date(NOW.getTime() - 2 * HOUR) })}`, "The access token expired."],
  ];
  for (const [authorization, description] of cases) {
    const { access, queries } = await check(authorization);
    assert.ok(!access.ok, authorization);
    assert.equal(access.response.status, 401, authorization);
    const challenge = access.response.headers.get("www-authenticate") ?? "";
    assert.match(challenge, /^Bearer realm="AI Multi"/);
    if (description) {
      assert.ok(challenge.includes(`error="invalid_token", error_description="${description}"`), challenge);
      assert.deepEqual(await access.response.json(), { error: "invalid_token", error_description: description });
    } else assert.doesNotMatch(challenge, /error=/);
    assert.deepEqual(queries, [], authorization);
  }
});

test("once the person disconnects the app, its next request gets 401, though its token hasn't expired", async () => {
  const refused: Array<[string, Grant | null]> = [
    ["disconnected on Connected apps", grant({ revokedAt: new Date(NOW.getTime() - 1000) })],
    ["gone", null],
    ["another person's grant", grant({ userId: "someone-else" })],
    ["a scope the grant no longer holds", grant({ scopes: ["read"] })],
    ["a guest", grant({ user: { ...grant().user, isGuest: true } })],
    ["an unconfirmed email", grant({ user: { ...grant().user, emailVerifiedAt: null } })],
  ];
  for (const [why, row] of refused) {
    const { access } = await check(`Bearer ${token()}`, { row });
    assert.ok(!access.ok, why);
    assert.equal(access.response.status, 401, why);
    assert.match(access.response.headers.get("www-authenticate") ?? "", /error="invalid_token"/, why);
  }
});

test("the app is the one whose addresses are its own scheme, and Connected apps knows its grants", () => {
  // Release builds, debug builds once the app is on Google Play (Multi#745), and com.example.multi, which debug builds
  // keep until then.
  for (const id of ["io.github.samuelpinop.aimulti", "io.github.samuelpinop.aimulti.debug", "com.example.multi"]) {
    assert.equal(isMobileAppRedirect(`${id}:/oauth2redirect`), true, id);
  }
  assert.equal(isMobileAppRedirect("IO.GITHUB.SAMUELPINOP.AIMULTI:/oauth2redirect"), true);
  assert.equal(isMobileAppRedirect("io.github.samuelpinop.aimulti.evil:/oauth2redirect"), false);
  assert.equal(isMobileAppRedirect("io.github.samuelpinop:/oauth2redirect"), false);
  assert.equal(isMobileAppRedirect("com.example.multi.evil:/oauth2redirect"), false);
  assert.equal(isMobileAppRedirect("https://io.github.samuelpinop.aimulti/oauth2redirect"), false);
  assert.equal(isMobileAppRedirect("not an address"), false);
  assert.equal(isMobileAppConnection({ name: "AI Multi for Android", address: "io.github.samuelpinop.aimulti" }), true);
  assert.equal(isMobileAppConnection({ name: "AI Multi for Android", address: "io.github.samuelpinop.aimulti.debug" }), true);
  // A grant keeps the name the app had when it was made, and is still the app.
  assert.equal(isMobileAppConnection({ name: "Multi for Android", address: "com.example.multi" }), true);
  assert.equal(isMobileAppConnection({ name: "AI Multi for Android", address: "claude.ai" }), false);
  assert.equal(isMobileAppConnection({ name: "Multi for Android", address: "claude.ai" }), false);
  assert.equal(isMobileAppConnection({ name: "Claude", address: "io.github.samuelpinop.aimulti" }), false);
  assert.equal(isMobileAppConnection({ name: "AI Multi for Android", address: null }), false);
  // The filter that finds someone's phones, whose changes their open pages hear of (#744), takes the same ones.
  assert.deepEqual(MOBILE_APP_GRANTS, {
    clientName: { in: ["AI Multi for Android", "Multi for Android"] },
    clientAddress: { in: ["io.github.samuelpinop.aimulti", "io.github.samuelpinop.aimulti.debug", "com.example.multi"] },
  });
});
