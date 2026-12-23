import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { fcmSender } from "./fcm";
import { changedMessage, chatMessage, FCM_SCOPE, type PushSettings } from "./push-core";

// A fake Firebase (#689): Google's token endpoint and FCM's send, as fetch sees them. The key is made for this test only.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SETTINGS: PushSettings = {
  projectId: "multi-push-test",
  clientEmail: "push@multi-push-test.iam.gserviceaccount.com",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  keyId: "key-1",
  tokenUri: "https://oauth2.googleapis.com/token",
  fcmUrl: "https://fcm.googleapis.com",
};
const SEND = "https://fcm.googleapis.com/v1/projects/multi-push-test/messages:send";
const ADDRESS = "cXN2bWZ1bmtmYWtlLWZpZA";
const MESSAGE = changedMessage(ADDRESS);

type Call = { url: string; headers: Record<string, string>; body: string };
type Answer = { status: number; body?: unknown };

function fakeFirebase({ sends = [] as Answer[], tokens = [] as Answer[] } = {}) {
  const calls: Call[] = [];
  let issued = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: String(init?.body ?? "") });
    const answer =
      url === SETTINGS.tokenUri
        ? (tokens.shift() ?? { status: 200, body: { access_token: `token-${++issued}`, expires_in: 3599, token_type: "Bearer" } })
        : (sends.shift() ?? { status: 200, body: { name: "projects/multi-push-test/messages/1" } });
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status });
  }) as typeof globalThis.fetch;
  return { fetch, calls, tokenCalls: () => calls.filter((call) => call.url === SETTINGS.tokenUri), sendCalls: () => calls.filter((call) => call.url === SEND) };
}

const unregistered = { status: 404, body: { error: { code: 404, status: "NOT_FOUND", details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }] } } };

test("the service account signs its request for a token, and the token is kept until a minute before it expires", async () => {
  let now = Date.UTC(2026, 11, 20, 12);
  const firebase = fakeFirebase();
  const send = fcmSender(SETTINGS, { fetch: firebase.fetch, now: () => now });

  assert.equal(await send(MESSAGE), "sent");
  const [asked] = firebase.tokenCalls();
  assert.equal(asked.headers["content-type"], "application/x-www-form-urlencoded");
  const form = new URLSearchParams(asked.body);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [header, claims, signature] = form.get("assertion")!.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT", kid: "key-1" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
    iss: SETTINGS.clientEmail,
    scope: FCM_SCOPE,
    aud: SETTINGS.tokenUri,
    iat: now / 1000,
    exp: now / 1000 + 3600,
  });
  assert.ok(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url")), "signed with the service account's key");

  // The message: to the app's address, with the token.
  const [sent] = firebase.sendCalls();
  assert.equal(sent.headers.authorization, "Bearer token-1");
  assert.equal(sent.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(sent.body), { message: { fid: ADDRESS, data: { type: "changed" }, android: { collapse_key: "changed" } } });

  now += 58 * 60_000;
  assert.equal(await send(MESSAGE), "sent");
  assert.equal(firebase.tokenCalls().length, 1, "the same token, 58 minutes on");
  now += 60_000;
  assert.equal(await send(MESSAGE), "sent");
  assert.equal(firebase.tokenCalls().length, 2, "a new one in its last minute");
  assert.equal(firebase.sendCalls().at(-1)?.headers.authorization, "Bearer token-2");
});

test("messages sent at once share one request for a token", async () => {
  const firebase = fakeFirebase();
  const send = fcmSender(SETTINGS, { fetch: firebase.fetch });
  assert.deepEqual(await Promise.all([send(MESSAGE), send(changedMessage("second-fid")), send(changedMessage("third-fid"))]), ["sent", "sent", "sent"]);
  assert.equal(firebase.tokenCalls().length, 1);
  assert.equal(firebase.sendCalls().length, 3);

  // Whatever the message, it goes out as it is.
  assert.equal(await send(chatMessage(ADDRESS, "p1")), "sent");
  assert.deepEqual(JSON.parse(firebase.sendCalls()[3].body), { message: { fid: ADDRESS, data: { type: "chat", projectId: "p1" }, android: { priority: "high" } } });
});

test("an address Firebase says is unregistered is gone; a token Google stopped taking is replaced once", async () => {
  const gone = fakeFirebase({ sends: [unregistered] });
  assert.equal(await fcmSender(SETTINGS, { fetch: gone.fetch })(MESSAGE), "gone");

  const unauthorized = { status: 401, body: { error: { code: 401, status: "UNAUTHENTICATED", details: [] } } };
  const renewed = fakeFirebase({ sends: [unauthorized] });
  assert.equal(await fcmSender(SETTINGS, { fetch: renewed.fetch })(MESSAGE), "sent");
  assert.deepEqual(
    renewed.sendCalls().map((call) => call.headers.authorization),
    ["Bearer token-1", "Bearer token-2"],
  );

  const refused = fakeFirebase({ sends: [unauthorized, unauthorized] });
  assert.equal(await fcmSender(SETTINGS, { fetch: refused.fetch })(MESSAGE), "failed", "only one more try");
  assert.equal(refused.sendCalls().length, 2);
});

test("an outage, a quota or a token Google won't give fails without a word of the address or the key in the log", async (t) => {
  const logged: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logged.push(args));

  const outage = fakeFirebase({ sends: [{ status: 503 }] });
  assert.equal(await fcmSender(SETTINGS, { fetch: outage.fetch })(MESSAGE), "failed");
  const quota = fakeFirebase({ sends: [{ status: 429, body: { error: { status: "RESOURCE_EXHAUSTED", details: [{ errorCode: "QUOTA_EXCEEDED" }] } } }] });
  assert.equal(await fcmSender(SETTINGS, { fetch: quota.fetch })(MESSAGE), "failed");
  const noToken = fakeFirebase({ tokens: [{ status: 400, body: { error: "invalid_grant" } }] });
  assert.equal(await fcmSender(SETTINGS, { fetch: noToken.fetch })(MESSAGE), "failed");
  assert.equal(noToken.sendCalls().length, 0, "nothing sent without a token");
  const offline = fcmSender(SETTINGS, { fetch: (async () => Promise.reject(new TypeError("fetch failed"))) as typeof globalThis.fetch });
  assert.equal(await offline(MESSAGE), "failed");

  assert.deepEqual(logged, [
    ["phone_push_failed", { status: 503, code: null }],
    ["phone_push_failed", { status: 429, code: "QUOTA_EXCEEDED" }],
    ["phone_push_failed", { step: "token", status: 400 }],
    ["phone_push_failed", { error: "TypeError" }],
  ]);
  const text = JSON.stringify(logged);
  assert.ok(!text.includes(ADDRESS) && !text.includes("PRIVATE KEY") && !text.includes("token-"), text);
});
