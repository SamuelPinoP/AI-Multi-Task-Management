import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import http from "node:http";

/**
 * Playwright global setup: a stand-in for Google's sign-in endpoints (#356), so
 * the Google tests never depend on accounts.google.com. The app reaches it
 * through GOOGLE_OAUTH_URL, which scripts/run-playwright-e2e.mjs and
 * playwright.config.ts set to http://127.0.0.1:<E2E port + 1001>, with the
 * client below. The code it hands out carries the request, and works once.
 *
 * - /o/oauth2/v2/auth stands in for Google's account chooser. The account
 *   "picked" is the JSON claims in the `stub_account` cookie that a test sets
 *   for this host; `stub_error` (such as "access_denied") cancels instead.
 * - /token checks the code, client, secret, redirect address and PKCE verifier
 *   the way Google does, then returns an ID token for that account. The
 *   account's claims can override any other (nonce, aud, iss, exp,
 *   email_verified), to test the app's own checks.
 * - /oauth2/v3/certs serves the public half of a key made for this run, as
 *   Google serves its keys, and every ID token is signed with it (RS256), so
 *   the Android app's Google sign-in (#725) checks real signatures.
 * - GET /test/tries?sub=<id> says how often the app tried a code of that account.
 * - POST /test/id-token stands in for Android's account sheet: it signs an ID
 *   token as Google gives the app, for the server's client with the app's
 *   Android client as `azp`, with the JSON body's `claims` overriding any.
 *   `"key": "stranger"` signs with another key under the run key's ID, as a
 *   forgery would.
 */
export const GOOGLE_STUB_CLIENT_ID = "e2e-client.apps.googleusercontent.com";
export const GOOGLE_STUB_CLIENT_SECRET = "e2e-client-secret";
/** The app's Android client in the stand-in's Google Cloud project: GOOGLE_ANDROID_CLIENT_IDS on the e2e server. */
export const GOOGLE_STUB_ANDROID_CLIENT_ID = "e2e-android.apps.googleusercontent.com";

export function googleStubUrl() {
  return `http://127.0.0.1:${Number(process.env.E2E_PORT || "3100") + 1001}`;
}

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Signs ID tokens with this run's key, or another key under its ID. Null claims are left out. */
type Signer = (claims: Record<string, unknown>, key?: "google" | "stranger") => string;

function makeSigner(kid: string, google: KeyObject, stranger: KeyObject): Signer {
  return (claims, key = "google") => {
    const present = Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== null));
    const signed = `${base64url({ alg: "RS256", kid, typ: "JWT" })}.${base64url(present)}`;
    return `${signed}.${sign("RSA-SHA256", Buffer.from(signed), key === "stranger" ? stranger : google).toString("base64url")}`;
  };
}

function cookie(request: http.IncomingMessage, name: string) {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return null;
}

/** The codes already traded: Google takes each one once. */
const usedCodes = new Set<string>();
/** How often the app tried a code of each account, by its Google ID. */
const tries = new Map<unknown, number>();

type Grant = { account: Record<string, unknown>; clientId: string | null; redirectUri: string; nonce: string | null; challenge: string | null; method: string | null };

function authorize(request: http.IncomingMessage, url: URL, response: http.ServerResponse) {
  const redirectUri = url.searchParams.get("redirect_uri");
  if (!redirectUri) {
    response.writeHead(400).end("redirect_uri is required");
    return;
  }
  const back = new URL(redirectUri);
  back.searchParams.set("state", url.searchParams.get("state") ?? "");
  const error = cookie(request, "stub_error");
  if (error) {
    back.searchParams.set("error", error);
  } else {
    const grant: Grant = {
      account: JSON.parse(cookie(request, "stub_account") ?? "{}") as Record<string, unknown>,
      clientId: url.searchParams.get("client_id"),
      redirectUri,
      nonce: url.searchParams.get("nonce"),
      challenge: url.searchParams.get("code_challenge"),
      method: url.searchParams.get("code_challenge_method"),
    };
    back.searchParams.set("code", base64url(grant));
  }
  response.writeHead(302, { Location: back.toString() }).end();
}

function token(body: string, response: http.ServerResponse, signIdToken: Signer) {
  const form = new URLSearchParams(body);
  const json = (status: number, value: unknown) =>
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  const code = form.get("code") ?? "";
  let grant: Grant;
  try {
    grant = JSON.parse(Buffer.from(code, "base64url").toString("utf8")) as Grant;
  } catch {
    json(400, { error: "invalid_grant" });
    return;
  }
  tries.set(grant.account.sub, (tries.get(grant.account.sub) ?? 0) + 1);
  const verifier = form.get("code_verifier") ?? "";
  const valid =
    !usedCodes.has(code) &&
    form.get("grant_type") === "authorization_code" &&
    form.get("client_id") === GOOGLE_STUB_CLIENT_ID &&
    form.get("client_secret") === GOOGLE_STUB_CLIENT_SECRET &&
    grant.clientId === GOOGLE_STUB_CLIENT_ID &&
    form.get("redirect_uri") === grant.redirectUri &&
    grant.method === "S256" &&
    createHash("sha256").update(verifier).digest("base64url") === grant.challenge;
  if (!valid) {
    json(400, { error: "invalid_grant" });
    return;
  }
  usedCodes.add(code);
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://accounts.google.com",
    aud: GOOGLE_STUB_CLIENT_ID,
    iat: now,
    exp: now + 3600,
    nonce: grant.nonce,
    email_verified: true,
    ...grant.account,
  };
  json(200, {
    access_token: "stub-access-token",
    expires_in: 3599,
    token_type: "Bearer",
    scope: "openid email profile",
    id_token: signIdToken(claims),
  });
}

/** An ID token as Android's account sheet gives the app (#725): for the server's client, named for the app's Android client. */
function appIdToken(body: string, response: http.ServerResponse, signIdToken: Signer) {
  let asked: { claims?: Record<string, unknown>; key?: "google" | "stranger" };
  try {
    asked = JSON.parse(body) as typeof asked;
  } catch {
    response.writeHead(400).end("Send JSON");
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://accounts.google.com",
    aud: GOOGLE_STUB_CLIENT_ID,
    azp: GOOGLE_STUB_ANDROID_CLIENT_ID,
    iat: now,
    exp: now + 3600,
    email_verified: true,
    ...asked.claims,
  };
  response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id_token: signIdToken(claims, asked.key) }));
}

export default async function globalSetup() {
  // A key for this run, named anew each run so a server that kept the last run's keys looks again.
  const kid = `e2e-${randomBytes(4).toString("hex")}`;
  const google = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const signIdToken = makeSigner(kid, google.privateKey, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey);
  const certs = JSON.stringify({ keys: [{ ...google.publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" }] });

  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://stub");
    if (request.method === "GET" && url.pathname === "/o/oauth2/v2/auth") {
      authorize(request, url, response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/test/tries") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ tries: tries.get(url.searchParams.get("sub")) ?? 0 }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/oauth2/v3/certs") {
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }).end(certs);
      return;
    }
    if (request.method === "POST" && (url.pathname === "/token" || url.pathname === "/test/id-token")) {
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => (body += chunk));
      request.on("end", () => (url.pathname === "/token" ? token(body, response, signIdToken) : appIdToken(body, response, signIdToken)));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(googleStubUrl()).port), "127.0.0.1", resolve);
  });
  return async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}
