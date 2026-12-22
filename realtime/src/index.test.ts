// The Worker's checks and fan-out, with stand-ins for the parts of the Workers runtime it uses.
// Run with the app's unit tests (`npm run test:unit`), so it needs nothing from Cloudflare.
import assert from "node:assert/strict";
import test from "node:test";
import { createLiveToken, helloMessage, hintMessage, NOTIFY_SIGNATURE_HEADER, PING, PONG, signalMessage, SIGNAL_MAX_LENGTH, signNotify } from "../../src/lib/realtime-protocol";
import worker, { PersonChannel, type Env, type PersonState } from "./index";
import { MAX_NOTIFY_BYTES, MAX_SIGNALS_PER_MINUTE, MAX_SOCKETS } from "./limits";

const SECRET = "e2e-realtime-secret-not-a-real-secret-0123";
const HELLO = helloMessage();

class FakeSocket {
  sent: string[] = [];
  closed: { code: number; reason: string } | null = null;
  broken = false;
  send(message: string) {
    if (this.broken) throw new Error("WebSocket is closed");
    this.sent.push(message);
  }
  close(code: number, reason: string) {
    this.closed = { code, reason };
  }
}

const runtime = globalThis as unknown as Record<string, unknown>;
runtime.WebSocketPair = class {
  0 = new FakeSocket();
  1 = new FakeSocket();
};
runtime.WebSocketRequestResponsePair = class {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
};

function fakeState() {
  const sockets: FakeSocket[] = [];
  const state = {
    sockets,
    autoResponse: null as unknown,
    acceptWebSocket(socket: WebSocket) {
      sockets.push(socket as unknown as FakeSocket);
    },
    getWebSockets() {
      return sockets.filter((socket) => !socket.closed) as unknown as WebSocket[];
    },
    setWebSocketAutoResponse(pair: unknown) {
      state.autoResponse = pair;
    },
  };
  return state;
}

/** People's channels as the Worker reaches them: each records the requests it gets. */
function fakeEnv(answer = () => new Response(null, { status: 204 })) {
  const requests: { person: string; url: string; method: string; body: string; upgrade: string | null }[] = [];
  const env: Env = {
    REALTIME_SECRET: SECRET,
    PEOPLE: {
      idFromName: (name) => ({ name }),
      get: (id) => ({
        async fetch(input: Request | string, init?: RequestInit) {
          const request = typeof input === "string" ? new Request(input, init) : input;
          requests.push({
            person: (id as { name: string }).name,
            url: request.url,
            method: request.method,
            body: request.method === "POST" ? await request.text() : "",
            upgrade: request.headers.get("Upgrade"),
          });
          return answer();
        },
      }),
    },
  };
  return { env, requests };
}

const connectRequest = (token: string, upgrade = true) =>
  new Request(`https://realtime.example/connect?token=${encodeURIComponent(token)}`, { headers: upgrade ? { Upgrade: "websocket" } : {} });

async function notifyRequest(body: string, { secret = SECRET, at = Date.now(), signed = true } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (signed) headers[NOTIFY_SIGNATURE_HEADER] = await signNotify(secret, body, at);
  return new Request("https://realtime.example/notify", { method: "POST", headers, body });
}

test("without its secret the Worker answers nothing", async () => {
  for (const secret of [undefined, "", "too-short"]) {
    const { env, requests } = fakeEnv();
    env.REALTIME_SECRET = secret;
    const { token } = await createLiveToken(SECRET, "user_1", Date.now());
    assert.equal((await worker.fetch(connectRequest(token), env)).status, 503);
    assert.equal((await worker.fetch(await notifyRequest(JSON.stringify({ to: ["user_1"], hint: { kind: "change" } })), env)).status, 503);
    assert.equal(requests.length, 0);
  }
});

test("a socket opens only with a valid token, and only on its own user's channel", async () => {
  const { env, requests } = fakeEnv();
  const { token } = await createLiveToken(SECRET, "user_1", Date.now());
  assert.equal((await worker.fetch(connectRequest(token, false), env)).status, 426, "not a WebSocket");

  const expired = (await createLiveToken(SECRET, "user_1", Date.now() - 2 * 60 * 60 * 1000)).token;
  const forged = (await createLiveToken("someone-elses-secret-that-is-long-enough", "user_1", Date.now())).token;
  for (const bad of [expired, forged, "", "aim_rt_x.y"]) {
    assert.equal((await worker.fetch(connectRequest(bad), env)).status, 401, bad);
  }
  assert.equal(requests.length, 0, "a refused token reaches no channel");

  assert.equal((await worker.fetch(connectRequest(token), env)).status, 204);
  assert.deepEqual(
    requests.map(({ person, upgrade }) => ({ person, upgrade })),
    [{ person: "user_1", upgrade: "websocket" }],
  );
});

test("unsigned, stale or altered notify calls are refused", async () => {
  const { env, requests } = fakeEnv();
  const body = JSON.stringify({ to: ["user_1"], hint: { kind: "change" } });
  assert.equal((await worker.fetch(await notifyRequest(body, { signed: false }), env)).status, 401);
  assert.equal((await worker.fetch(await notifyRequest(body, { at: Date.now() - 10 * 60 * 1000 }), env)).status, 401);
  assert.equal((await worker.fetch(await notifyRequest(body, { secret: "someone-elses-secret-that-is-long-enough" }), env)).status, 401);
  const signedForAnother = await notifyRequest(JSON.stringify({ to: ["user_2"], hint: { kind: "change" } }));
  const altered = new Request(signedForAnother.url, { method: "POST", headers: signedForAnother.headers, body });
  assert.equal((await worker.fetch(altered, env)).status, 401);
  assert.equal(requests.length, 0);
});

test("a signed call that isn't a notify call, or is too big, is refused", async () => {
  const { env, requests } = fakeEnv();
  for (const body of ["{}", JSON.stringify({ to: ["user_1"], hint: { kind: "change", title: "Secret" } }), "not json"]) {
    assert.equal((await worker.fetch(await notifyRequest(body), env)).status, 400, body);
  }
  const huge = JSON.stringify({ to: ["user_1"], hint: { kind: "change" }, padding: "x".repeat(MAX_NOTIFY_BYTES) });
  assert.equal((await worker.fetch(await notifyRequest(huge), env)).status, 413);
  assert.equal((await worker.fetch(new Request("https://realtime.example/notify"), env)).status, 404, "GET");
  assert.equal((await worker.fetch(new Request("https://realtime.example/other"), env)).status, 404);
  assert.equal(requests.length, 0);
});

test("a notify call reaches each person named, once", async () => {
  const { env, requests } = fakeEnv();
  const hint = { kind: "chat" as const, projectId: "project_1", from: "tab_1" };
  const response = await worker.fetch(await notifyRequest(JSON.stringify({ to: ["user_1", "user_2", "user_1"], hint })), env);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { sent: 2 });
  assert.deepEqual(
    requests.map(({ person, url, method, body }) => ({ person, url, method, body })),
    ["user_1", "user_2"].map((person) => ({ person, url: "https://person/send", method: "POST", body: hintMessage(hint) })),
  );
});

test("a person who can't be reached doesn't stop the others", async () => {
  let calls = 0;
  const { env } = fakeEnv(() => {
    calls += 1;
    if (calls === 1) throw new Error("Durable Object reset");
    return new Response(null, { status: 204 });
  });
  const response = await worker.fetch(await notifyRequest(JSON.stringify({ to: ["user_1", "user_2"], hint: { kind: "change" } })), env);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { sent: 1 });
});

test("a channel answers pings without waking, and says hello to each new socket", () => {
  const state = fakeState();
  const channel = new PersonChannel(state as unknown as PersonState);
  assert.deepEqual({ ...(state.autoResponse as object) }, { request: PING, response: PONG });
  const client = channel.accept() as unknown as FakeSocket;
  assert.ok(client instanceof FakeSocket);
  assert.equal(state.sockets.length, 1);
  assert.deepEqual(state.sockets[0].sent, [HELLO]);
});

test("past its limit, a channel closes its oldest sockets", () => {
  const state = fakeState();
  const channel = new PersonChannel(state as unknown as PersonState);
  for (let index = 0; index < MAX_SOCKETS + 2; index += 1) channel.accept();
  assert.deepEqual(
    state.sockets.map((socket) => socket.closed?.code ?? null),
    [1008, 1008, ...Array.from({ length: MAX_SOCKETS }, () => null)],
  );
});

test("a hint goes to every open socket, past one that's closing", async () => {
  const state = fakeState();
  const channel = new PersonChannel(state as unknown as PersonState);
  channel.accept();
  channel.accept();
  channel.accept();
  state.sockets[0].broken = true;
  const message = hintMessage({ kind: "change" });
  const response = await channel.fetch(new Request("https://person/send", { method: "POST", body: message }));
  assert.equal(response.status, 204);
  assert.deepEqual(
    state.sockets.map((socket) => socket.sent),
    [[HELLO], [HELLO, message], [HELLO, message]],
  );
  assert.equal((await channel.fetch(new Request("https://person/other"))).status, 404);
});

/** A channel with that many tabs connected, each having had its hello. */
function connected(tabs: number) {
  const state = fakeState();
  const channel = new PersonChannel(state as unknown as PersonState);
  for (let index = 0; index < tabs; index += 1) channel.accept();
  for (const socket of state.sockets) socket.sent = [];
  return { channel, sockets: state.sockets, say: (index: number, message: string | ArrayBuffer) => channel.webSocketMessage(state.sockets[index] as unknown as WebSocket, message) };
}

test("a tab's signal goes to the person's other devices, never back to it (#743)", () => {
  const { sockets, say } = connected(3);
  const signal = signalMessage({ from: "tab-1", data: { kind: "want", file: "f1" } });
  sockets[2].broken = true;
  say(0, signal);
  assert.deepEqual(
    sockets.map((socket) => socket.sent),
    [[], [signal], []],
    "past one that's closing, and not back to the sender",
  );
  // The Worker reads only who a signal is from and for: what the devices say to each other is theirs.
  const answer = signalMessage({ from: "tab-2", to: "tab-1", data: { kind: "something new", nested: { list: [1, 2] } } });
  say(1, answer);
  assert.deepEqual(sockets[0].sent, [answer]);
});

test("anything else a tab sends goes nowhere", () => {
  const { sockets, say } = connected(2);
  const long = signalMessage({ from: "tab-1", data: { text: "x".repeat(SIGNAL_MAX_LENGTH) } });
  for (const message of ["hello", "{", helloMessage(), hintMessage({ kind: "change" }), '{"type":"signal"}', '{"type":"signal","signal":{"from":"<b>","data":{}}}', long, new ArrayBuffer(8)]) say(0, message);
  assert.deepEqual(sockets[1].sent, []);
  assert.equal(sockets[0].closed, null);
});

test("a socket that floods the others with signals is closed", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T12:00:00.000Z") });
  const { sockets, say } = connected(2);
  const signal = signalMessage({ from: "tab-1", data: { kind: "want", file: "f1" } });
  for (let index = 0; index < MAX_SIGNALS_PER_MINUTE; index += 1) say(0, signal);
  assert.equal(sockets[0].closed, null);
  assert.equal(sockets[1].sent.length, MAX_SIGNALS_PER_MINUTE);
  // The next minute starts the count again.
  t.mock.timers.tick(60_000);
  for (let index = 0; index < MAX_SIGNALS_PER_MINUTE; index += 1) say(0, signal);
  assert.equal(sockets[0].closed, null);
  say(0, signal);
  assert.deepEqual(sockets[0].closed, { code: 1008, reason: "Too many messages" });
  assert.equal(sockets[1].sent.length, MAX_SIGNALS_PER_MINUTE * 2);
});

test("a channel finishes the close a tab starts", () => {
  const channel = new PersonChannel(fakeState() as unknown as PersonState);
  for (const [code, expected] of [
    [1000, 1000],
    [1001, 1001],
    [1005, 1000],
    [1006, 1000],
  ]) {
    const socket = new FakeSocket();
    channel.webSocketClose(socket as unknown as WebSocket, code, "bye");
    assert.deepEqual(socket.closed, { code: expected, reason: "bye" });
  }
  const closed = new FakeSocket();
  closed.close = () => {
    throw new Error("already closed");
  };
  assert.doesNotThrow(() => channel.webSocketClose(closed as unknown as WebSocket, 1000, ""));
});

test("the Worker's module exports only what the runtime accepts from it: its handler and its Durable Object class", async () => {
  // workerd reads every export of the main module as an entry point, and refused to start on a number (#496).
  for (const [name, value] of Object.entries(await import("./index"))) {
    if (name === "default") assert.equal(typeof (value as { fetch?: unknown }).fetch, "function");
    else assert.equal(typeof value, "function", `${name} is exported but is neither a handler nor a class`);
  }
});
