import assert from "node:assert/strict";
import test from "node:test";
import {
  createLiveToken,
  helloMessage,
  HINT_MAX_LENGTH,
  hintMessage,
  ICE_SERVERS,
  LIVE_TOKEN_SECONDS,
  NOTIFY_MAX_AGE_SECONDS,
  NOTIFY_MAX_PEOPLE,
  passOn,
  PONG,
  readHint,
  readLiveMessage,
  readNotifyCall,
  readSignal,
  SIGNAL_MAX_LENGTH,
  signalMessage,
  signNotify,
  verifyLiveToken,
  verifyNotify,
} from "./realtime-protocol";

const SECRET = "e2e-realtime-secret-not-a-real-secret-0123";
const OTHER_SECRET = "another-realtime-secret-that-is-long-enough";
const NOW = Date.parse("2026-12-15T12:00:00.000Z");

test("a token opens its own user's channel until it expires", async () => {
  const { token, expiresAt } = await createLiveToken(SECRET, "user_1", NOW);
  assert.match(token, /^aim_rt_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(expiresAt, NOW + LIVE_TOKEN_SECONDS * 1000);
  assert.equal(await verifyLiveToken(SECRET, token, NOW), "user_1");
  assert.equal(await verifyLiveToken(SECRET, token, expiresAt - 1000), "user_1");
  assert.equal(await verifyLiveToken(SECRET, token, expiresAt), null, "expired");
});

test("forged, altered and malformed tokens open nothing", async () => {
  const { token } = await createLiveToken(SECRET, "user_1", NOW);
  const [payload, signature] = token.slice("aim_rt_".length).split(".");
  // Someone else's ID with the first token's signature.
  const otherPayload = Buffer.from(JSON.stringify({ v: 1, sub: "user_2", exp: NOW / 1000 + 3600 })).toString("base64url");
  const flipped = `${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;
  for (const forged of [
    (await createLiveToken(OTHER_SECRET, "user_1", NOW)).token,
    `aim_rt_${otherPayload}.${signature}`,
    `aim_rt_${payload}.${flipped}`,
    `aim_rt_${payload}`,
    `aim_rt_${payload}.${signature}.extra`,
    token.replace("aim_rt_", "aim_at_"),
    "",
    "aim_rt_!!!.???",
    `${token}${"x".repeat(600)}`,
  ]) {
    assert.equal(await verifyLiveToken(SECRET, forged, NOW), null, forged);
  }
  // A short secret neither makes nor accepts tokens.
  await assert.rejects(createLiveToken("short", "user_1", NOW));
  assert.equal(await verifyLiveToken("short", token, NOW), null);
});

test("a token is only made for an ID", async () => {
  await assert.rejects(createLiveToken(SECRET, "user 1", NOW));
  await assert.rejects(createLiveToken(SECRET, "", NOW));
});

test("a notify call is accepted only with its own body, the right secret and a recent time", async () => {
  const body = JSON.stringify({ to: ["user_1"], hint: { kind: "change" } });
  const header = await signNotify(SECRET, body, NOW);
  assert.match(header, /^t=\d+,v1=[A-Za-z0-9_-]+$/);
  assert.equal(await verifyNotify(SECRET, header, body, NOW), true);
  assert.equal(await verifyNotify(SECRET, header, body, NOW + NOTIFY_MAX_AGE_SECONDS * 1000), true);
  assert.equal(await verifyNotify(SECRET, header, body, NOW + (NOTIFY_MAX_AGE_SECONDS + 1) * 1000), false, "replayed later");
  assert.equal(await verifyNotify(SECRET, header, body, NOW - (NOTIFY_MAX_AGE_SECONDS + 1) * 1000), false, "from the future");
  assert.equal(await verifyNotify(SECRET, header, body.replace("user_1", "user_2"), NOW), false, "another body");
  assert.equal(await verifyNotify(OTHER_SECRET, header, body, NOW), false, "another secret");
  assert.equal(await verifyNotify(SECRET, await signNotify(OTHER_SECRET, body, NOW), body, NOW), false);
  assert.equal(await verifyNotify(SECRET, null, body, NOW), false, "unsigned");
  assert.equal(await verifyNotify(SECRET, "", body, NOW), false);
  assert.equal(await verifyNotify(SECRET, header.replace(/^t=\d+/, `t=${NOW / 1000 + 1}`), body, NOW), false, "another time");
  assert.equal(await verifyNotify("short", header, body, NOW), false);
});

test("a hint carries a kind and IDs, and nothing else", () => {
  assert.deepEqual(readHint({ kind: "change" }), { kind: "change" });
  assert.deepEqual(readHint({ kind: "chat", projectId: "cm123", from: "tab-1" }), { kind: "chat", projectId: "cm123", from: "tab-1" });
  assert.deepEqual(readHint({ kind: "direct", users: ["a", "b"] }), { kind: "direct", users: ["a", "b"] });
  for (const bad of [
    null,
    "change",
    [],
    {},
    { kind: "Change" },
    { kind: "x".repeat(21) },
    { kind: "change", title: "Secret plans" },
    { kind: "change", projectId: "has space" },
    { kind: "change", projectId: 5 },
    { kind: "change", from: "x".repeat(65) },
    { kind: "direct", users: ["a", "b", "c"] },
    { kind: "direct", users: "a" },
    { kind: "direct", users: ["a b"] },
  ]) {
    assert.equal(readHint(bad), null, JSON.stringify(bad));
  }
  assert.ok(JSON.stringify(readHint({ kind: "direct", projectId: "p".repeat(64), users: ["u".repeat(64), "v".repeat(64)], from: "f".repeat(64) })).length <= HINT_MAX_LENGTH);
});

test("a notify call names each person once, up to its limit", () => {
  assert.deepEqual(readNotifyCall(JSON.stringify({ to: ["a", "b", "a"], hint: { kind: "change" } })), { to: ["a", "b"], hint: { kind: "change" } });
  const many = Array.from({ length: NOTIFY_MAX_PEOPLE }, (_, index) => `user_${index}`);
  assert.equal(readNotifyCall(JSON.stringify({ to: many, hint: { kind: "change" } }))?.to.length, NOTIFY_MAX_PEOPLE);
  for (const bad of [
    "",
    "not json",
    JSON.stringify({ to: [], hint: { kind: "change" } }),
    JSON.stringify({ to: [...many, "one_more"], hint: { kind: "change" } }),
    JSON.stringify({ to: ["a b"], hint: { kind: "change" } }),
    JSON.stringify({ to: "a", hint: { kind: "change" } }),
    JSON.stringify({ to: ["a"], hint: { kind: "change", body: "text" } }),
    JSON.stringify({ to: ["a"] }),
  ]) {
    assert.equal(readNotifyCall(bad), null, bad);
  }
});

test("tabs read hello, hints and pongs, and ignore anything else", () => {
  assert.deepEqual(readLiveMessage(JSON.stringify({ type: "hello" })), { type: "hello" });
  assert.deepEqual(readLiveMessage(hintMessage({ kind: "chat", projectId: "p1" })), { type: "hint", hint: { kind: "chat", projectId: "p1" } });
  assert.equal(readLiveMessage(PONG), PONG);
  assert.equal(readLiveMessage(JSON.stringify({ type: "hint", hint: { kind: "chat", text: "hi" } })), null);
  assert.equal(readLiveMessage(JSON.stringify({ type: "other" })), null);
  assert.equal(readLiveMessage("{"), null);
});

test("a hello says how a person's devices connect to each other; one from an older Worker doesn't (#743)", () => {
  assert.deepEqual(readLiveMessage(helloMessage()), { type: "hello", ice: ICE_SERVERS });
  assert.deepEqual(readLiveMessage(helloMessage([])), { type: "hello", ice: [] });
  const relay = [{ urls: ["turn:turn.example.com:3478?transport=udp"], username: "u", credential: "c" }];
  assert.deepEqual(readLiveMessage(helloMessage(relay)), { type: "hello", ice: relay });
  for (const ice of ["stun:example.com", [{ urls: "stun:example.com" }], [{ urls: ["https://example.com"] }], [null], Array.from({ length: 11 }, () => ({ urls: [] }))]) {
    assert.deepEqual(readLiveMessage(JSON.stringify({ type: "hello", ice })), { type: "hello" }, JSON.stringify(ice).slice(0, 60));
  }
});

test("a signal carries who it's from, who it's for and any data, and nothing else (#743)", () => {
  const signal = { from: "tab-1", to: "tab-2", data: { kind: "offer", sdp: "v=0" } };
  assert.deepEqual(readSignal(signal), signal);
  assert.deepEqual(readSignal({ from: "tab-1", data: {} }), { from: "tab-1", data: {} });
  assert.deepEqual(readLiveMessage(signalMessage(signal)), { type: "signal", signal });
  for (const [why, value] of Object.entries({
    "no sender": { data: {} },
    "a sender that isn't an ID": { from: "a b", data: {} },
    "a receiver that isn't an ID": { from: "tab-1", to: "", data: {} },
    "no data": { from: "tab-1" },
    "data that isn't an object": { from: "tab-1", data: ["x"] },
    "something extra": { from: "tab-1", data: {}, user: "someone-else" },
    "too long": { from: "tab-1", data: { text: "x".repeat(SIGNAL_MAX_LENGTH) } },
    "a list": [signal],
    "nothing": null,
  })) {
    assert.equal(readSignal(value), null, why);
  }
});

test("only signals are passed on, written afresh (#743)", () => {
  const signal = { from: "tab-1", data: { kind: "want" } };
  assert.equal(passOn(signalMessage(signal)), signalMessage(signal));
  assert.equal(passOn(JSON.stringify({ signal, type: "signal", extra: "dropped" })), signalMessage(signal));
  for (const text of [PONG, "{", helloMessage(), JSON.stringify({ type: "hint", hint: { kind: "change" } }), "x".repeat(SIGNAL_MAX_LENGTH * 2)]) assert.equal(passOn(text), null, text.slice(0, 40));
});
