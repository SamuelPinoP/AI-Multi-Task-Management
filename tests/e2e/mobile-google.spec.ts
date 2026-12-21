import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { MOBILE_APP_IDS } from "../../src/lib/mobile/app";
import { GOOGLE_STUB_CLIENT_ID, googleStubUrl } from "./google-stub";
import { queryDatabase, sessionUserId, signUpAndLogIn } from "./helpers";

// #725: the Android app signs in with Google in one tap. Android's account sheet is played by
// tests/e2e/google-stub.ts, which signs ID tokens with a key made for the run and serves its public
// half as Google serves its keys; the test does what the app does with them (SamuelPinoP/Multi#850).

const PHONE_REDIRECT = `${MOBILE_APP_IDS[0]}:/oauth2redirect`;

type Tokens = { access_token: string; token_type: string; expires_in: number; refresh_token: string; scope: string };

const gmailAccount = () => {
  const id = randomUUID().slice(0, 8);
  return { sub: `2${Date.now()}${Math.floor(Math.random() * 1e6)}`, email: `e2e.phone.${id}@gmail.com`, name: `E2E Phone ${id}` };
};

/** As the app registers before every sign-in: public, under its own scheme. */
async function registerApp(request: APIRequestContext) {
  const response = await request.post("/api/oauth/register", {
    data: {
      client_name: "Multi for Android",
      redirect_uris: [PHONE_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "read write offline_access",
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

async function newNonce(request: APIRequestContext) {
  const response = await request.post("/api/mobile/google/nonce");
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { nonce: string }).nonce;
}

/** What Android's account sheet hands the app: an ID token for the account, with the nonce; `claims` and `key` make a bad one. */
async function idToken(request: APIRequestContext, claims: Record<string, unknown>, key?: "stranger") {
  const response = await request.post(`${googleStubUrl()}/test/id-token`, { data: { claims, key } });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id_token: string }).id_token;
}

const signIn = (request: APIRequestContext, clientId: string, token: string) =>
  request.post("/api/mobile/google", { form: { client_id: clientId, id_token: token, scope: "read write offline_access" } });

async function refusal(response: Awaited<ReturnType<typeof signIn>>) {
  expect(response.status(), await response.text()).toBe(400);
  return ((await response.json()) as { error: string }).error;
}

async function userFor(email: string) {
  const { rows } = await queryDatabase<{ id: string; passwordHash: string | null; emailVerifiedAt: Date | null }>(
    `SELECT id, "passwordHash", "emailVerifiedAt" FROM "User" WHERE email = $1`,
    [email],
  );
  return rows[0];
}

async function grantsOf(userId: string) {
  const { rows } = await queryDatabase<{ clientId: string; clientName: string; scopes: string[] }>(
    `SELECT "clientId", "clientName", scopes FROM "McpGrant" WHERE "userId" = $1 AND "revokedAt" IS NULL`,
    [userId],
  );
  return rows;
}

test("a new person signs in with Google in the app, with no browser and no Allow, syncs, and the token endpoint refreshes", async ({ request }) => {
  // The app learns from the metadata it already reads that it may offer Google, and which client to ask Google for.
  const metadata = (await (await request.get("/.well-known/oauth-authorization-server")).json()) as {
    token_endpoint: string;
    prompt_values_supported: string[];
    google_sign_in: { server_client_id: string; nonce_endpoint: string; token_endpoint: string };
  };
  expect(metadata.google_sign_in.server_client_id).toBe(GOOGLE_STUB_CLIENT_ID);
  expect(new URL(metadata.google_sign_in.nonce_endpoint).pathname).toBe("/api/mobile/google/nonce");
  expect(new URL(metadata.google_sign_in.token_endpoint).pathname).toBe("/api/mobile/google");
  expect(metadata.prompt_values_supported).toEqual(["create"]);

  const clientId = await registerApp(request);
  const account = gmailAccount();
  const response = await signIn(request, clientId, await idToken(request, { ...account, nonce: await newNonce(request) }));
  expect(response.status(), await response.text()).toBe(200);
  const tokens = (await response.json()) as Tokens;
  expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "read write offline_access" });

  // Made as web sign-in makes it: confirmed by Google, no password, linked by Google's id, with the app's grant.
  const user = await userFor(account.email);
  expect(user.passwordHash).toBeNull();
  expect(user.emailVerifiedAt).not.toBeNull();
  const { rows: links } = await queryDatabase<{ providerAccountId: string }>(
    `SELECT "providerAccountId" FROM "OAuthAccount" WHERE provider = 'google' AND "userId" = $1`,
    [user.id],
  );
  expect(links).toEqual([{ providerAccountId: account.sub }]);
  expect(await grantsOf(user.id)).toEqual([{ clientId, clientName: "Multi for Android", scopes: ["read", "write"] }]);

  // The app's API takes its token, as after the consent page.
  const sync = await request.post("/api/mobile/sync", {
    headers: { authorization: `Bearer ${tokens.access_token}` },
    data: { account: user.id, cursor: null, changes: [] },
  });
  expect(sync.status(), await sync.text()).toBe(200);
  const refreshed = await request.post("/api/oauth/token", { form: { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token } });
  expect(refreshed.status(), await refreshed.text()).toBe(200);
  expect(((await refreshed.json()) as Tokens).scope).toBe("read write offline_access");
});

test("someone with an account signs in to it, and Connected apps lists the phone", async ({ page, request }) => {
  const account = gmailAccount();
  await signUpAndLogIn(page, "Google phone", { email: account.email, name: account.name });
  const userId = await sessionUserId(page.context());

  const clientId = await registerApp(request);
  const response = await signIn(request, clientId, await idToken(request, { ...account, nonce: await newNonce(request) }));
  expect(response.status(), await response.text()).toBe(200);
  expect(await grantsOf(userId)).toEqual([{ clientId, clientName: "Multi for Android", scopes: ["read", "write"] }]);
  // Google vouches for Gmail addresses, so the account is linked; its password still works.
  expect((await userFor(account.email)).passwordHash).not.toBeNull();

  await page.goto("/integrations");
  const row = page.getByRole("region", { name: "Connected apps" }).getByRole("listitem").filter({ hasText: "Multi for Android" });
  await expect(row).toBeVisible();
  await expect(row.getByText("Syncs with the Multi app on your Android phone")).toBeVisible();
});

test("a token for another app, with a bad signature, expired, or used twice is refused, each with its own answer", async ({ request }) => {
  const clientId = await registerApp(request);
  const account = gmailAccount();
  const nonce = await newNonce(request);

  // Google gave it to another app: its azp isn't one of GOOGLE_ANDROID_CLIENT_IDS.
  expect(await refusal(await signIn(request, clientId, await idToken(request, { ...account, nonce, azp: "another-app.apps.googleusercontent.com" })))).toBe(
    "unauthorized_client",
  );
  // Signed with a key that isn't Google's, under Google's key ID.
  expect(await refusal(await signIn(request, clientId, await idToken(request, { ...account, nonce }, "stranger")))).toBe("invalid_grant");
  // Google's, but expired.
  const past = Math.floor(Date.now() / 1000) - 120;
  expect(await refusal(await signIn(request, clientId, await idToken(request, { ...account, nonce, iat: past - 3600, exp: past })))).toBe("invalid_grant");
  // A nonce AI Multi never gave out.
  expect(await refusal(await signIn(request, clientId, await idToken(request, { ...account, nonce: "made-up" })))).toBe("invalid_nonce");
  expect(await userFor(account.email)).toBeUndefined();

  // None of those used up the nonce: the real token signs in, once.
  const token = await idToken(request, { ...account, nonce });
  expect((await signIn(request, clientId, token)).status()).toBe(200);
  expect(await refusal(await signIn(request, clientId, token))).toBe("invalid_nonce");
  expect(await grantsOf((await userFor(account.email)).id)).toHaveLength(1);

  // The app's description of each comes with it.
  const unauthorized = await signIn(request, clientId, await idToken(request, { ...account, nonce: await newNonce(request), azp: "x" }));
  expect(await unauthorized.json()).toEqual({ error: "unauthorized_client", error_description: "This app can't sign in with Google on this AI Multi." });
});
