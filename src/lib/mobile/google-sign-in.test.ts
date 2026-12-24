// #725: the Android app signs in with Google's ID token and gets the same tokens as the consent page
// gives it, with the tables in memory, Google's signature check and the account lookup played by the
// test, and refreshing done by the real token endpoint. The signature check itself is tested in
// src/lib/google-id-token.test.ts, and the database's part in tests/e2e/mobile-google.spec.ts.
import assert from "node:assert/strict";
import test from "node:test";
import type { GoogleIdentity, GoogleSignInError } from "../google-auth-core";
import type { IdTokenSignature } from "../google-id-token";
import { verifyAccessToken } from "../mcp/access-token";
import { hashSecret } from "../mcp/oauth";
import { memoryStore } from "../mcp/oauth-memory-store";
import { createOAuthServer } from "../mcp/oauth-server";
import type { StoredAccount } from "../mcp/oauth-store";
import { RATE_LIMITS } from "../rate-limit-core";
import { MOBILE_APP_IDS, MOBILE_APP_NAME } from "./app";
import { createMobileGoogleSignIn, type GoogleAccountFinder, type NonceStore } from "./google-sign-in";
import { googleAndroidClientIds, googleSignInMetadata, MOBILE_GOOGLE_ERRORS, mobileGoogleSignIn, NONCE_SECONDS } from "./google-sign-in-core";

const ORIGIN = "https://ai-multi.example";
const RESOURCE = `${ORIGIN}/api/mobile`;
const SECRET = "test-secret-that-is-long-enough-0123456789";
const SERVER_CLIENT = "web-client.apps.googleusercontent.com";
const RELEASE = "release.apps.googleusercontent.com";
const DEBUG = "debug.apps.googleusercontent.com";
const ENV = {
  MOBILE_APP_ENABLED: "true",
  MCP_TOKEN_SECRET: SECRET,
  APP_BASE_URL: ORIGIN,
  GOOGLE_CLIENT_ID: SERVER_CLIENT,
  GOOGLE_CLIENT_SECRET: "web-secret",
  GOOGLE_ANDROID_CLIENT_IDS: ` ${RELEASE}, ${DEBUG} ,`,
};
const START = Date.parse("2026-12-21T12:00:00.000Z");
const IP = "198.51.100.7";
const PHONE_REDIRECT = `${MOBILE_APP_IDS[0]}:/oauth2redirect`;

/** The claims of an ID token Google gave the app; a test overrides any of them. */
const googleClaims = (nonce: string, overrides: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: SERVER_CLIENT,
  azp: RELEASE,
  sub: "google-123",
  email: "Someone@Gmail.com",
  email_verified: true,
  name: "Someone",
  iat: START / 1000,
  exp: START / 1000 + 3600,
  nonce,
  ...overrides,
});

/** A stand-in for an ID token: the claims as JSON, or what Google's signature check should say about it. */
type FakeToken = { claims: Record<string, unknown> } | { refused: Exclude<IdTokenSignature, { ok: true }>["reason"] };
const tokenFor = (fake: FakeToken) => JSON.stringify(fake);

/** The person's AI Multi account. Its address and name are its own, not the Google account's. */
const PERSON: StoredAccount = { isGuest: false, emailVerifiedAt: new Date(START), email: "ana@example.com", name: "Ana Ruiz", username: "ana_r" };

function setup({ env = ENV as Record<string, string | undefined> } = {}) {
  let clock = START;
  const accounts = new Map([["person", PERSON]]);
  const memory = memoryStore(accounts);
  const nonceRows = new Map<string, Date>();
  const nonces: NonceStore = {
    create: async (hash, expiresAt) => void nonceRows.set(hash, expiresAt),
    async consume(hash, now) {
      const expiresAt = nonceRows.get(hash);
      nonceRows.delete(hash);
      return Boolean(expiresAt && expiresAt > now);
    },
  };
  // What web sign-in's account lookup answers; tests change it.
  const lookups: Array<{ identity: GoogleIdentity; ip: string | null }> = [];
  let answer: Awaited<ReturnType<GoogleAccountFinder>> = { userId: "person", created: false, account: PERSON };
  const limited = new Set<string>();
  const counted: Array<[string, string | null]> = [];
  const rateLimit = async (rule: { name: string }, identifier: string | null) => {
    counted.push([rule.name, identifier]);
    return { allowed: !limited.has(rule.name), retryAfterSeconds: 120 };
  };
  const now = () => new Date(clock);
  const signIn = createMobileGoogleSignIn({
    env,
    store: memory.store,
    nonces,
    verifyIdToken: async (idToken) => {
      const fake = JSON.parse(idToken) as FakeToken;
      return "claims" in fake ? { ok: true, claims: fake.claims } : { ok: false, reason: fake.refused };
    },
    accountFor: async (identity, request) => {
      lookups.push({ identity, ...request });
      return answer;
    },
    rateLimit,
    now,
  });
  const oauth = createOAuthServer({ env, store: memory.store, resolveClientMetadata: async () => ({ ok: false, problem: "unreachable", detail: "" }), rateLimit, now });
  return {
    signIn,
    oauth,
    ...memory,
    accounts,
    nonceRows,
    lookups,
    limited,
    counted,
    answer: (value: typeof answer) => void (answer = value),
    advance: (ms: number) => void (clock += ms),
  };
}
type Site = ReturnType<typeof setup>;

function post(path: string, fields: Record<string, string | null> = {}, headers: Record<string, string> = {}) {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value !== null) body.set(name, value);
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": IP, ...headers },
    body: body.toString(),
  });
}

/** The app's registration, as it registers before every sign-in: public, under its own scheme. */
async function registerApp(site: Site, redirectUris = [PHONE_REDIRECT], method = "none") {
  const response = await site.oauth.register(
    new Request(`${ORIGIN}/api/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": IP },
      body: JSON.stringify({ client_name: "Multi", redirect_uris: redirectUris, token_endpoint_auth_method: method, scope: "read write offline_access" }),
    }),
  );
  assert.equal(response.status, 201);
  return (await response.json()) as { client_id: string; client_secret?: string };
}

async function newNonce(site: Site) {
  const response = await site.signIn.nonce(post("/api/mobile/google/nonce"));
  assert.equal(response.status, 200);
  return ((await response.json()) as { nonce: string }).nonce;
}

const signInWith = (site: Site, clientId: string, token: FakeToken | string, fields: Record<string, string | null> = {}) =>
  site.signIn.signIn(
    post("/api/mobile/google", { client_id: clientId, id_token: typeof token === "string" ? token : tokenFor(token), scope: "read write offline_access", ...fields }),
  );

type Tokens = { access_token: string; token_type: string; expires_in: number; refresh_token: string; scope: string; email: string; name: string };
const errorOf = async (response: Response) => {
  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: keyof typeof MOBILE_GOOGLE_ERRORS; error_description: string };
  assert.equal(body.error_description, MOBILE_GOOGLE_ERRORS[body.error]);
  return body.error;
};

test("the app's Android clients come from GOOGLE_ANDROID_CLIENT_IDS, and its Google sign-in needs them, the app and Google sign-in", () => {
  assert.deepEqual(googleAndroidClientIds(ENV), [RELEASE, DEBUG]);
  assert.deepEqual(googleAndroidClientIds({ GOOGLE_ANDROID_CLIENT_IDS: `${RELEASE},${RELEASE}` }), [RELEASE]);
  assert.deepEqual(googleAndroidClientIds({}), []);
  assert.deepEqual(mobileGoogleSignIn(ENV), {
    serverClientId: SERVER_CLIENT,
    androidClientIds: [RELEASE, DEBUG],
    certsUrl: "https://www.googleapis.com/oauth2/v3/certs",
  });
  assert.equal(mobileGoogleSignIn({ ...ENV, MOBILE_APP_ENABLED: "false" }), null);
  assert.equal(mobileGoogleSignIn({ ...ENV, GOOGLE_CLIENT_SECRET: "" }), null);
  assert.equal(mobileGoogleSignIn({ ...ENV, GOOGLE_ANDROID_CLIENT_IDS: " , " }), null);
  // The tests' stand-in serves Google's keys too.
  assert.equal(mobileGoogleSignIn({ ...ENV, GOOGLE_OAUTH_URL: "http://127.0.0.1:4101" })?.certsUrl, "http://127.0.0.1:4101/oauth2/v3/certs");
});

test("sign-in's metadata tells the app it may offer Google, with the client to ask Google for, only while it's on", async () => {
  assert.deepEqual(googleSignInMetadata(ENV, ORIGIN), {
    google_sign_in: {
      server_client_id: SERVER_CLIENT,
      nonce_endpoint: `${ORIGIN}/api/mobile/google/nonce`,
      token_endpoint: `${ORIGIN}/api/mobile/google`,
    },
  });
  const on = await setup().oauth.authorizationServerMetadata(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`)).json();
  assert.equal(on.google_sign_in.server_client_id, SERVER_CLIENT);
  assert.equal(on.token_endpoint, `${ORIGIN}/api/oauth/token`);
  const off = await setup({ env: { ...ENV, GOOGLE_ANDROID_CLIENT_IDS: undefined } })
    .oauth.authorizationServerMetadata(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))
    .json();
  assert.equal(off.google_sign_in, undefined);
  assert.equal(off.issuer, ORIGIN);
});

test("both endpoints answer 404 unless the app, Google sign-in and its Android clients are all set", async () => {
  for (const env of [
    { ...ENV, MOBILE_APP_ENABLED: undefined },
    { ...ENV, GOOGLE_CLIENT_ID: undefined },
    { ...ENV, GOOGLE_ANDROID_CLIENT_IDS: undefined },
  ]) {
    const site = setup({ env });
    assert.equal((await site.signIn.nonce(post("/api/mobile/google/nonce"))).status, 404);
    assert.equal((await signInWith(site, "aim_ci_x", { claims: {} })).status, 404);
    assert.equal(site.nonceRows.size, 0);
    assert.equal(site.counted.length, 0);
  }
});

test("a nonce is random, kept only as its hash, lasts five minutes and counts against the network", async () => {
  const site = setup();
  const response = await site.signIn.nonce(post("/api/mobile/google/nonce"));
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = (await response.json()) as { nonce: string; expires_in: number };
  assert.match(body.nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(body.expires_in, NONCE_SECONDS);
  assert.equal(NONCE_SECONDS, 300);
  assert.deepEqual([...site.nonceRows], [[hashSecret(body.nonce), new Date(START + 300_000)]]);
  assert.notEqual(await newNonce(site), body.nonce);
  assert.deepEqual(site.counted, [
    [RATE_LIMITS.oauthIp.name, IP],
    [RATE_LIMITS.oauthIp.name, IP],
  ]);

  site.limited.add(RATE_LIMITS.oauthIp.name);
  const limited = await site.signIn.nonce(post("/api/mobile/google/nonce"));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "120");
  assert.equal(site.nonceRows.size, 2);
});

test("Google's ID token signs the app in with no consent page: the consent page's tokens, grant and name, and the token endpoint refreshes them", async () => {
  const site = setup();
  const { client_id: clientId } = await registerApp(site);
  const nonce = await newNonce(site);
  const response = await signInWith(site, clientId, { claims: googleClaims(nonce) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const tokens = (await response.json()) as Tokens;
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, "read write offline_access");
  assert.match(tokens.refresh_token, /^aim_rt_/);
  // Who is signed in (#760) is the AI Multi account, not the Google one, and the refresh says the same.
  assert.deepEqual([tokens.email, tokens.name], ["ana@example.com", "Ana Ruiz"]);

  // Bound to the app's API, for the account web sign-in found, in a grant named as the consent page names it.
  const check = verifyAccessToken(tokens.access_token, { secret: SECRET, resource: RESOURCE, now: new Date(START) });
  assert.ok(check.ok);
  assert.equal(check.claims.userId, "person");
  assert.equal(check.claims.clientId, clientId);
  assert.deepEqual(check.claims.scopes, ["read", "write"]);
  assert.equal(verifyAccessToken(tokens.access_token, { secret: SECRET, resource: `${ORIGIN}/api/mcp`, now: new Date(START) }).ok, false);
  const [grant] = [...site.grants.values()];
  assert.deepEqual(
    { userId: grant.userId, clientId: grant.clientId, clientName: grant.clientName, clientAddress: grant.clientAddress, scopes: grant.scopes },
    { userId: "person", clientId, clientName: MOBILE_APP_NAME, clientAddress: MOBILE_APP_IDS[0], scopes: ["read", "write"] },
  );
  assert.equal(check.claims.grantId, grant.id);

  // Web sign-in's lookup got Google's identity and the network.
  assert.deepEqual(site.lookups, [
    { identity: { sub: "google-123", email: "someone@gmail.com", name: "Someone", hostedDomain: null }, ip: IP },
  ]);
  // After registering and the nonce, it counted against the network as a log-in does, then as a new device of the account and the app.
  assert.deepEqual(site.counted.slice(2), [
    [RATE_LIMITS.loginIp.name, IP],
    [RATE_LIMITS.oauthAccount.name, "person"],
    [RATE_LIMITS.oauthClient.name, clientId],
  ]);
  assert.equal(site.nonceRows.size, 0);

  const refreshed = await site.oauth.token(post("/api/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token }));
  assert.equal(refreshed.status, 200);
  const next = (await refreshed.json()) as Tokens;
  assert.equal(next.scope, "read write offline_access");
  assert.deepEqual([next.email, next.name], ["ana@example.com", "Ana Ruiz"]);
  const nextCheck = verifyAccessToken(next.access_token, { secret: SECRET, resource: RESOURCE, now: new Date(START) });
  assert.ok(nextCheck.ok);
  assert.equal(nextCheck.claims.grantId, grant.id);

  // Another phone registers again, so it has a grant of its own, as on the consent page; it may ask for less.
  const second = await registerApp(site);
  const again = await signInWith(site, second.client_id, { claims: googleClaims(await newNonce(site)) }, { scope: "read offline_access" });
  assert.equal(again.status, 200);
  assert.equal(((await again.json()) as Tokens).scope, "read offline_access");
  assert.equal(site.grants.size, 2);
  assert.equal(site.refreshTokens.size, 2);
});

test("a new account is made by web sign-in's rules, and its refusals are the app's to explain", async () => {
  const site = setup();
  const { client_id: clientId } = await registerApp(site);
  // Google gave no name, and nobody has a username before they pick one, so the address stands in for the name.
  const account = { email: "someone@gmail.com", name: null, username: null };
  site.accounts.set("new-person", { ...PERSON, ...account });
  site.answer({ userId: "new-person", created: true, account });
  const made = await signInWith(site, clientId, { claims: googleClaims(await newNonce(site)) });
  assert.equal(made.status, 200);
  const { email, name } = (await made.json()) as Tokens;
  assert.deepEqual([email, name], ["someone@gmail.com", "someone@gmail.com"]);
  assert.equal([...site.grants.values()][0].userId, "new-person");

  const refusals: Array<[GoogleSignInError, string]> = [
    ["google-account-exists", "account_exists"],
    ["google-signup-disabled", "signup_disabled"],
    ["google-failed", "invalid_grant"],
  ];
  for (const [error, code] of refusals) {
    site.answer({ error });
    assert.equal(await errorOf(await signInWith(site, clientId, { claims: googleClaims(await newNonce(site)) })), code);
  }
  site.answer({ retryAfterSeconds: 900 });
  const limited = await signInWith(site, clientId, { claims: googleClaims(await newNonce(site)) });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "900");
  assert.equal(((await limited.json()) as { error: string }).error, "temporarily_unavailable");
  assert.equal(site.grants.size, 1);
});

test("a token Google didn't sign, for another audience, expired, unconfirmed, or given to another app is refused, and leaves the nonce", async () => {
  const site = setup();
  const { client_id: clientId } = await registerApp(site);
  const nonce = await newNonce(site);
  const cases: Array<[FakeToken, string]> = [
    [{ refused: "signature" }, "invalid_grant"],
    [{ refused: "malformed" }, "invalid_grant"],
    [{ claims: googleClaims(nonce, { aud: RELEASE }) }, "invalid_grant"],
    [{ claims: googleClaims(nonce, { iss: "https://evil.example" }) }, "invalid_grant"],
    [{ claims: googleClaims(nonce, { exp: START / 1000 }) }, "invalid_grant"],
    [{ claims: googleClaims(nonce, { email_verified: false }) }, "unverified_email"],
    [{ claims: googleClaims(nonce, { azp: "another-app.apps.googleusercontent.com" }) }, "unauthorized_client"],
    [{ claims: googleClaims(nonce, { azp: SERVER_CLIENT }) }, "unauthorized_client"],
    [{ claims: googleClaims(nonce, { azp: undefined }) }, "unauthorized_client"],
    [{ claims: googleClaims(nonce, { nonce: undefined }) }, "invalid_nonce"],
  ];
  for (const [token, code] of cases) assert.equal(await errorOf(await signInWith(site, clientId, token)), code, JSON.stringify(token));
  assert.equal(site.lookups.length, 0);
  assert.equal(site.grants.size, 0);
  // None of them used up the nonce, so the real token still signs in.
  assert.equal((await signInWith(site, clientId, { claims: googleClaims(nonce, { azp: DEBUG }) })).status, 200);
});

test("a nonce works once and for five minutes, and only one AI Multi gave out", async () => {
  const site = setup();
  const { client_id: clientId } = await registerApp(site);
  const nonce = await newNonce(site);
  const token = { claims: googleClaims(nonce) };
  assert.equal((await signInWith(site, clientId, token)).status, 200);
  // The same token again, within its hour: the nonce is used.
  assert.equal(await errorOf(await signInWith(site, clientId, token)), "invalid_nonce");
  assert.equal(await errorOf(await signInWith(site, clientId, { claims: googleClaims("made-up-nonce") })), "invalid_nonce");

  const late = await newNonce(site);
  site.advance(NONCE_SECONDS * 1000);
  assert.equal(await errorOf(await signInWith(site, clientId, { claims: googleClaims(late, { exp: (START + 3_600_000) / 1000 }) })), "invalid_nonce");
  assert.equal(site.lookups.length, 1);
  assert.equal(site.grants.size, 1);
});

test("only the Android app's own registration signs in, with its secret when it has one", async () => {
  const site = setup({ env: { ...ENV, MCP_ENABLED: "true" } });
  const token = async () => ({ claims: googleClaims(await newNonce(site)) });
  const aiApp = await registerApp(site, ["https://app.example/callback"]);
  for (const clientId of [aiApp.client_id, "aim_ci_unknown", "https://app.example/oauth/client.json"]) {
    const response = await signInWith(site, clientId, await token());
    assert.equal(response.status, 401);
    assert.equal(((await response.json()) as { error: string }).error, "invalid_client");
  }
  const withSecret = await registerApp(site, [PHONE_REDIRECT], "client_secret_post");
  assert.equal((await signInWith(site, withSecret.client_id, await token())).status, 401);
  assert.equal((await signInWith(site, withSecret.client_id, await token(), { client_secret: "wrong" })).status, 401);
  assert.equal((await signInWith(site, withSecret.client_id, await token(), { client_secret: withSecret.client_secret! })).status, 200);
  assert.equal(site.lookups.length, 1);
});

test("a request that isn't a sign-in is refused before Google's check", async () => {
  const site = setup();
  const { client_id: clientId } = await registerApp(site);
  const token = tokenFor({ claims: googleClaims(await newNonce(site)) });
  const json = await site.signIn.signIn(
    new Request(`${ORIGIN}/api/mobile/google`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: clientId, id_token: token }) }),
  );
  assert.equal(json.status, 400);
  assert.equal(((await json.json()) as { error: string }).error, "invalid_request");
  const broken: Array<Record<string, string | null>> = [{ id_token: null }, { client_id: null }, { scope: "read admin" }];
  for (const fields of broken) {
    const response = await signInWith(site, clientId, token, fields);
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as { error: string }).error, /^invalid_(request|scope)$/);
  }
  const twice = new URLSearchParams([["client_id", clientId], ["id_token", token], ["id_token", token]]);
  const repeated = await site.signIn.signIn(
    new Request(`${ORIGIN}/api/mobile/google`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: twice.toString() }),
  );
  assert.equal(((await repeated.json()) as { error: string }).error, "invalid_request");
  assert.equal(site.lookups.length, 0);
  assert.equal(site.nonceRows.size, 1);
});

test("too many tries from one network, or for one account, are refused with when to try again", async () => {
  const site = setup();
  const { client_id: clientId } = await registerApp(site);
  site.limited.add(RATE_LIMITS.loginIp.name);
  const network = await signInWith(site, clientId, { claims: googleClaims(await newNonce(site)) });
  assert.equal(network.status, 429);
  assert.equal(network.headers.get("retry-after"), "120");
  assert.equal(site.lookups.length, 0);

  site.limited.clear();
  site.limited.add(RATE_LIMITS.oauthAccount.name);
  const account = await signInWith(site, clientId, { claims: googleClaims(await newNonce(site)) });
  assert.equal(account.status, 429);
  assert.equal(site.grants.size, 0);
});

test("when Google's keys or the signing secret are missing, the answer is 503, so the app says to try later", async () => {
  const site = setup();
  const { client_id: clientId } = await registerApp(site);
  const keys = await signInWith(site, clientId, { refused: "keys-unavailable" });
  assert.equal(keys.status, 503);
  assert.equal(((await keys.json()) as { error: string }).error, "server_error");

  const consoleError = console.error;
  console.error = () => {};
  try {
    const noSecret = setup({ env: { ...ENV, MCP_TOKEN_SECRET: undefined } });
    assert.equal((await signInWith(noSecret, clientId, { claims: {} })).status, 503);
  } finally {
    console.error = consoleError;
  }
});
