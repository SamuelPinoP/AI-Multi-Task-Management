// The live-updates Worker (#496). One Durable Object per person holds the sockets of their open
// browsers through the Hibernation API, so a quiet socket costs nothing. The app's server calls
// /notify, signed, after each change, naming the people it concerns and a hint (a kind and IDs);
// each named person's object passes the hint to their sockets, and their tabs refetch from the app.
// What it shares with the app (tokens, signatures, hints) is in src/lib/realtime-protocol.ts.
import {
  HELLO_MESSAGE,
  hintMessage,
  MIN_REALTIME_SECRET_LENGTH,
  NOTIFY_SIGNATURE_HEADER,
  PING,
  PONG,
  readNotifyCall,
  verifyLiveToken,
  verifyNotify,
} from "../../src/lib/realtime-protocol";
import { MAX_NOTIFY_BYTES, MAX_SOCKETS } from "./limits";

// The runtime reads every export of this module as an entry point (the handler and the Durable Object class),
// and refuses to start on anything else: constants live in limits.ts, and types are erased.

// The few parts of the Workers runtime this file uses, declared here instead of loading
// @cloudflare/workers-types, so the app's own type check and unit tests cover this file too.
export type PersonState = {
  acceptWebSocket(socket: WebSocket): void;
  getWebSockets(): WebSocket[];
  setWebSocketAutoResponse(pair: unknown): void;
};
type PersonStub = { fetch(input: Request | string, init?: RequestInit): Promise<Response> };
type PeopleNamespace = { idFromName(name: string): unknown; get(id: unknown): PersonStub };
export type Env = { REALTIME_SECRET?: string; PEOPLE: PeopleNamespace };
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } };
declare const WebSocketRequestResponsePair: { new (request: string, response: string): unknown };

function person(env: Env, userId: string) {
  return env.PEOPLE.get(env.PEOPLE.idFromName(userId));
}

/** A tab opening its socket: a token for a user opens that user's channel and no other. */
async function connect(request: Request, env: Env, secret: string, token: string) {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket.", { status: 426 });
  const userId = await verifyLiveToken(secret, token, Date.now());
  if (!userId) return new Response("Invalid or expired token.", { status: 401 });
  return person(env, userId).fetch(request);
}

/** The app's server, after a change: one hint, passed to each person named. */
async function notify(request: Request, env: Env, secret: string) {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_NOTIFY_BYTES) return new Response("Too large.", { status: 413 });
  const body = await request.text();
  if (body.length > MAX_NOTIFY_BYTES) return new Response("Too large.", { status: 413 });
  if (!(await verifyNotify(secret, request.headers.get(NOTIFY_SIGNATURE_HEADER), body, Date.now()))) {
    return new Response("Not signed with this Worker's secret, or too old.", { status: 401 });
  }
  const call = readNotifyCall(body);
  if (!call) return new Response("Not a notify call.", { status: 400 });
  const message = hintMessage(call.hint);
  const results = await Promise.allSettled(call.to.map((userId) => person(env, userId).fetch("https://person/send", { method: "POST", body: message })));
  return Response.json({ sent: results.filter((result) => result.status === "fulfilled" && result.value.ok).length }, { status: 202 });
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const secret = env.REALTIME_SECRET ?? "";
    // Without its secret the Worker can't tell the app's calls from forged ones, so it answers none.
    if (secret.length < MIN_REALTIME_SECRET_LENGTH) return new Response("Live updates aren't set up here.", { status: 503 });
    const url = new URL(request.url);
    if (url.pathname === "/connect") return connect(request, env, secret, url.searchParams.get("token") ?? "");
    if (url.pathname === "/notify" && request.method === "POST") return notify(request, env, secret);
    return new Response("Not found.", { status: 404 });
  },
};

export default worker;

/**
 * One person's open sockets. It sleeps between hints, and the runtime answers a tab's "ping" with "pong" without
 * waking it, so a tab can check its socket still works for free.
 */
export class PersonChannel {
  constructor(private readonly state: PersonState) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      return new Response(null, { status: 101, webSocket: this.accept() } as ResponseInit);
    }
    if (request.method === "POST" && new URL(request.url).pathname === "/send") {
      this.send(await request.text());
      return new Response(null, { status: 204 });
    }
    return new Response("Not found.", { status: 404 });
  }

  /** Takes a new socket, says hello on it, and closes the oldest past MAX_SOCKETS. Returns the tab's end. */
  accept() {
    const { 0: client, 1: server } = new WebSocketPair();
    this.state.acceptWebSocket(server);
    server.send(HELLO_MESSAGE);
    const sockets = this.state.getWebSockets();
    for (const socket of sockets.slice(0, Math.max(sockets.length - MAX_SOCKETS, 0))) socket.close(1008, "Too many connections");
    return client;
  }

  /** Passes a message to every open socket; one that's closing doesn't stop the rest. */
  send(message: string) {
    for (const socket of this.state.getWebSockets()) {
      try {
        socket.send(message);
      } catch {
        // Closing already: the runtime calls webSocketClose for it.
      }
    }
  }

  /** Tabs send only "ping", which the runtime answers; anything else is ignored. */
  webSocketMessage() {}

  /** Finishes the closing handshake a tab started. */
  webSocketClose(socket: WebSocket, code: number, reason: string) {
    try {
      // 1005 and 1006 only describe a close; they can't be sent.
      socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // Closed already.
    }
  }

  webSocketError() {}
}
