import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { assertionClaims, changedMessage, chatMessage, FCM_SCOPE, pushSettings, readPushAddress, readSendAnswer, sendUrl } from "./push-core";

// A key made for this test only, never a real one.
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const account = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "service_account",
    project_id: "multi-push-test",
    private_key_id: "key-1",
    private_key: PEM,
    client_email: "push@multi-push-test.iam.gserviceaccount.com",
    ...fields,
  });

test("push messages are off until a service account's key is there, and usable (#689)", () => {
  assert.equal(pushSettings({}), null);
  assert.equal(pushSettings({ FIREBASE_SERVICE_ACCOUNT: "  " }), null);
  assert.equal(pushSettings({ FIREBASE_SERVICE_ACCOUNT: "not json" }), null);
  for (const fields of [
    { type: "authorized_user" },
    { project_id: undefined },
    { project_id: "Not A Project" },
    { client_email: "push" },
    { private_key: "not a key" },
    { token_uri: "ftp://oauth2.example/token" },
    { token_uri: "https://user:pass@oauth2.example/token" },
  ]) {
    assert.equal(pushSettings({ FIREBASE_SERVICE_ACCOUNT: account(fields) }), null, JSON.stringify(fields));
  }
  assert.equal(pushSettings({ FIREBASE_SERVICE_ACCOUNT: account(), FCM_API_URL: "fcm.example" }), null, "a test address that isn't one");

  assert.deepEqual(pushSettings({ FIREBASE_SERVICE_ACCOUNT: ` ${account()} ` }), {
    projectId: "multi-push-test",
    clientEmail: "push@multi-push-test.iam.gserviceaccount.com",
    privateKey: PEM,
    keyId: "key-1",
    tokenUri: "https://oauth2.googleapis.com/token",
    fcmUrl: "https://fcm.googleapis.com",
  });
  // The e2e stand-in: its own token endpoint in the key file, and its address for messages.
  const local = pushSettings({ FIREBASE_SERVICE_ACCOUNT: account({ token_uri: "http://127.0.0.1:4103/token", private_key_id: undefined }), FCM_API_URL: "http://127.0.0.1:4103/" });
  assert.equal(local?.tokenUri, "http://127.0.0.1:4103/token");
  assert.equal(local?.fcmUrl, "http://127.0.0.1:4103");
  assert.equal(local?.keyId, null);
  assert.equal(sendUrl(local!), "http://127.0.0.1:4103/v1/projects/multi-push-test/messages:send");
});

test("the message says only that something changed, exactly as the app reads it", () => {
  // SamuelPinoP/Multi, ARCHITECTURE.md, "Push messages": no notification, priority or time to live, and nothing the person wrote.
  assert.equal(
    JSON.stringify(changedMessage("cXN2bWZ1bmtmYWtlLWZpZA")),
    '{"message":{"fid":"cXN2bWZ1bmtmYWtlLWZpZA","data":{"type":"changed"},"android":{"collapse_key":"changed"}}}',
  );
});

test("a new chat message's push says only whose chat it is, wakes the phone, and is never folded into another (#746)", () => {
  // SamuelPinoP/Multi#858: no notification part, message or author, and no collapse key, which Firebase slows down.
  assert.equal(
    JSON.stringify(chatMessage("cXN2bWZ1bmtmYWtlLWZpZA", "cm2k7x1q90001")),
    '{"message":{"fid":"cXN2bWZ1bmtmYWtlLWZpZA","data":{"type":"chat","projectId":"cm2k7x1q90001"},"android":{"priority":"high"}}}',
  );
});

test("a sync's address is kept only when it can be one; anything else changes nothing", () => {
  assert.equal(readPushAddress(null), null);
  assert.equal(readPushAddress("cXN2bWZ1bmtmYWtlLWZpZA"), "cXN2bWZ1bmtmYWtlLWZpZA");
  assert.equal(readPushAddress("an older token:APA91b-x_y"), null, "a space");
  assert.equal(readPushAddress("older:APA91b-x_y"), "older:APA91b-x_y");
  for (const bad of ["", "x".repeat(256), "fid\n", "fid/../x"]) assert.equal(readPushAddress(bad), null, bad);
});

test("the service account asks for sending messages and nothing else, for an hour", () => {
  const settings = { clientEmail: "push@multi-push-test.iam.gserviceaccount.com", tokenUri: "https://oauth2.googleapis.com/token" };
  assert.deepEqual(assertionClaims(settings, Date.UTC(2026, 11, 20, 12, 0, 0, 999)), {
    iss: "push@multi-push-test.iam.gserviceaccount.com",
    scope: FCM_SCOPE,
    aud: "https://oauth2.googleapis.com/token",
    iat: 1797768000,
    exp: 1797771600,
  });
  assert.equal(FCM_SCOPE, "https://www.googleapis.com/auth/firebase.messaging");
});

test("Firebase's answers: an address that won't work again is forgotten; anything else is tried again with the next change", () => {
  const fcmError = (status: string, details: unknown[]) => ({ error: { code: 0, message: "…", status, details } });
  const errorCode = (code: string) => ({ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: code });
  const violation = (field: string) => ({ "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: [{ field, description: "…" }] });

  assert.deepEqual(readSendAnswer(200, { name: "projects/multi-push-test/messages/1" }), { outcome: "sent", code: null });
  assert.deepEqual(readSendAnswer(404, fcmError("NOT_FOUND", [errorCode("UNREGISTERED")])), { outcome: "gone", code: "UNREGISTERED" });
  assert.deepEqual(readSendAnswer(400, fcmError("INVALID_ARGUMENT", [errorCode("INVALID_ARGUMENT"), violation("message.fid")])), { outcome: "gone", code: "INVALID_ARGUMENT" });
  assert.deepEqual(readSendAnswer(400, fcmError("INVALID_ARGUMENT", [errorCode("INVALID_ARGUMENT"), violation("message.token")])), { outcome: "gone", code: "INVALID_ARGUMENT" });
  // A message Firebase can't read is a bug here, not a bad address: the address stays.
  assert.deepEqual(readSendAnswer(400, fcmError("INVALID_ARGUMENT", [errorCode("INVALID_ARGUMENT"), violation("message.data")])), { outcome: "failed", code: "INVALID_ARGUMENT" });
  assert.deepEqual(readSendAnswer(401, fcmError("UNAUTHENTICATED", [errorCode("THIRD_PARTY_AUTH_ERROR")])), { outcome: "unauthorized", code: "THIRD_PARTY_AUTH_ERROR" });
  // Settings of another Firebase project than the app's: the owner's to fix, so the addresses stay.
  assert.deepEqual(readSendAnswer(403, fcmError("PERMISSION_DENIED", [errorCode("SENDER_ID_MISMATCH")])), { outcome: "failed", code: "SENDER_ID_MISMATCH" });
  assert.deepEqual(readSendAnswer(404, fcmError("NOT_FOUND", [])), { outcome: "failed", code: "NOT_FOUND" }, "a project that isn't there");
  assert.deepEqual(readSendAnswer(429, fcmError("RESOURCE_EXHAUSTED", [errorCode("QUOTA_EXCEEDED")])), { outcome: "failed", code: "QUOTA_EXCEEDED" });
  assert.deepEqual(readSendAnswer(503, null), { outcome: "failed", code: null });
  assert.deepEqual(readSendAnswer(500, "<html>"), { outcome: "failed", code: null });
});

// Every API route that changes what a phone syncs (projects, labels, tasks with what blocks them, notes, the files of
// both, events and a project's members) tells the people's phones: notifyLive, which names them, or the follow-ups of the
// shared write functions and the handlers for attached files (#748), which call it. Deleting a goal does too: its tasks
// lose it (#787). One listed here says why its change reaches no phone.
const NO_PHONE_PUSH: Record<string, string> = {};
const SYNCED_WRITES =
  /\b(?:prisma|tx)\.(?:(?:task|taskLabel|taskDependency|event|project|projectMember|note|label|attachment)\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)|weeklyGoal\.(?:delete|deleteMany))\(/;
const SYNCED_WRITE_FUNCTIONS = /^import (?!type )[^;]*from "@\/lib\/(?:(?:task|event|note|project)-writes|attachments\/(?:api|server|mailbox))";/m;
const TELLS_PHONES = /\b(?:notifyLive|runFollowUps|attachedFile|deletedFile|changedRecording|checkedIn)\(/;

test("every API route that changes what a phone syncs tells the people's phones (#689)", () => {
  const root = path.join(process.cwd(), "src/app/api");
  const missing: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const route = file.replaceAll("\\", "/");
    if (!route.endsWith("route.ts") || route in NO_PHONE_PUSH) continue;
    const source = readFileSync(path.join(root, file), "utf8");
    const writes = SYNCED_WRITES.test(source) || (SYNCED_WRITE_FUNCTIONS.test(source) && /export (?:(?:async )?function|const) (?:POST|PATCH|PUT|DELETE)\b/.test(source));
    if (writes && !TELLS_PHONES.test(source)) missing.push(route);
  }
  assert.deepEqual(missing, [], "Call notifyLive with the people whose items changed, or runFollowUps with the write's follow-up, or list the route in NO_PHONE_PUSH with the reason.");
  for (const route of Object.keys(NO_PHONE_PUSH)) assert.ok(existsSync(path.join(root, route)), `${route} no longer exists`);
});
