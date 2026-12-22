// The contract between the app and its live-updates Worker (#496, in `realtime/`): the token a tab
// connects with, the signed call that asks the Worker to pass a hint on, and the messages a tab gets.
// Web Crypto only, with no Node, Next.js or Cloudflare imports, so the app's server, the Worker and the
// e2e tests' stand-in share this one copy and can't drift apart.
//
// A hint says what kind of thing changed and its IDs, never a title or any other text, so no one's
// content passes through Cloudflare: the tabs that get it refetch what they show from the app itself.
//
// A signal (#743) goes the other way: from one of a person's tabs, through the Worker, to that person's other
// devices and nobody else's. Two devices use a few of them to agree on a direct connection, over which one
// sends the other an attached file; the file never passes through the Worker.
//
// Tokens are signed, not stored, in the format of the AI apps' access tokens (src/lib/mcp/access-token.ts):
// `aim_rt_<payload>.<signature>`, the payload base64url JSON and the signature its HMAC-SHA256 with
// REALTIME_SECRET. A notify call's signature covers its time and body, as Stripe's webhooks do, so a
// recorded call can't be replayed later.

/** How long a connect token lasts. It's checked only when a socket opens, so an open socket outlives it. */
export const LIVE_TOKEN_SECONDS = 60 * 60;
/** The shortest REALTIME_SECRET accepted: 256 bits as base64 is 44 characters. */
export const MIN_REALTIME_SECRET_LENGTH = 32;
/** The header that carries a notify call's signature. */
export const NOTIFY_SIGNATURE_HEADER = "x-realtime-signature";
/** How far a notify call's time may be from the Worker's, either way, before it's refused. */
export const NOTIFY_MAX_AGE_SECONDS = 300;
/** The most people one notify call names; the app splits bigger audiences into several calls. */
export const NOTIFY_MAX_PEOPLE = 200;
/** The longest hint, as JSON. */
export const HINT_MAX_LENGTH = 512;
/** The longest signal, as JSON: a device's offer to connect, with its addresses, takes 1,000 to 4,000 characters. */
export const SIGNAL_MAX_LENGTH = 16_384;
/** What a tab sends to check that its socket still works, and the answer, which the Worker's runtime gives without waking anything. */
export const PING = "ping";
export const PONG = "pong";

const TOKEN_PREFIX = "aim_rt_";
const VERSION = 1;
/** IDs as the database makes them (cuid), and the tabs' own random IDs. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const KIND = /^[a-z]{1,20}$/;

/**
 * What changed, as far as a tab cares: "change" for anything a workspace page shows (tasks, events, projects,
 * members), "chat" for a project's chat, "direct" for a direct chat. The Worker passes on any short lowercase
 * word, so a new kind needs no new Worker.
 */
export type LiveHintKind = "change" | "chat" | "direct";

/**
 * A change, as IDs: `projectId` is the project whose chat changed, `users` the two people in a direct chat,
 * and `from` the tab that made the change, which already shows it and needn't refetch.
 */
export type LiveHint = { kind: LiveHintKind; projectId?: string; users?: string[]; from?: string };

/**
 * A message from one of a person's tabs to their other devices: `from` and `to` are tabs' IDs, and one without `to` is
 * for every device. The Worker passes `data` on unread, so a new kind of message between devices needs no new Worker.
 */
export type LiveSignal = { from: string; to?: string; data: Record<string, unknown> };

/**
 * A server that helps two devices connect directly, as WebRTC's RTCIceServer: a STUN server tells a device its own
 * address on the internet, and a TURN server carries what they send, still encrypted, when nothing more direct works.
 */
export type IceServer = { urls: string[]; username?: string; credential?: string };
/** Cloudflare's STUN service: free, with no limit, and it learns nothing but the address that asks. */
export const ICE_SERVERS: IceServer[] = [{ urls: ["stun:stun.cloudflare.com:3478"] }];

/**
 * What the Worker sends a tab: "hello" once its socket is ready, then one message per hint and per signal. A hello
 * without `ice` comes from a Worker deployed before signals, which passes none on.
 */
export type LiveMessage = { type: "hello"; ice?: IceServer[] } | { type: "hint"; hint: LiveHint } | { type: "signal"; signal: LiveSignal };

/** A notify call: the people to tell, and what to tell them. */
export type NotifyCall = { to: string[]; hint: LiveHint };

/** The hello, with the servers a tab's devices connect to each other with. */
export function helloMessage(ice: IceServer[] = ICE_SERVERS) {
  return JSON.stringify({ type: "hello", ice } satisfies LiveMessage);
}

const encoder = new TextEncoder();

function toBase64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** The bytes, or null for anything but their one canonical spelling, so no two tokens carry the same signature. */
function fromBase64url(text: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
    return toBase64url(bytes) === text ? bytes : null;
  } catch {
    return null;
  }
}

function hmacKey(secret: string) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signText(secret: string, text: string) {
  return toBase64url(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(text))));
}

/** Compared by Web Crypto, in constant time. */
async function signatureMatches(secret: string, text: string, signature: string) {
  const bytes = fromBase64url(signature);
  return bytes ? crypto.subtle.verify("HMAC", await hmacKey(secret), bytes, encoder.encode(text)) : false;
}

function isId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

/**
 * A token that opens `userId`'s channel, and only theirs, for LIVE_TOKEN_SECONDS from `now` (milliseconds).
 * `expiresAt` is in milliseconds too.
 */
export async function createLiveToken(secret: string, userId: string, now: number) {
  if (secret.length < MIN_REALTIME_SECRET_LENGTH) throw new Error(`REALTIME_SECRET must be at least ${MIN_REALTIME_SECRET_LENGTH} characters.`);
  if (!isId(userId)) throw new Error("Not a user ID.");
  const expires = Math.floor(now / 1000) + LIVE_TOKEN_SECONDS;
  const payload = toBase64url(encoder.encode(JSON.stringify({ v: VERSION, sub: userId, exp: expires })));
  const signed = `${TOKEN_PREFIX}${payload}`;
  return { token: `${signed}.${await signText(secret, signed)}`, expiresAt: expires * 1000 };
}

/** The user whose channel a token opens, or null for a forged, altered, expired or malformed one. */
export async function verifyLiveToken(secret: string, token: string, now: number): Promise<string | null> {
  if (secret.length < MIN_REALTIME_SECRET_LENGTH || !token.startsWith(TOKEN_PREFIX) || token.length > 512) return null;
  const parts = token.slice(TOKEN_PREFIX.length).split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!(await signatureMatches(secret, `${TOKEN_PREFIX}${payload}`, signature))) return null;
  const bytes = fromBase64url(payload);
  if (!bytes) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { v?: unknown; sub?: unknown; exp?: unknown };
    if (claims.v !== VERSION || !isId(claims.sub) || typeof claims.exp !== "number") return null;
    return claims.exp * 1000 > now ? claims.sub : null;
  } catch {
    return null;
  }
}

/** The NOTIFY_SIGNATURE_HEADER value for a notify call's body, stamped `now` (milliseconds). */
export async function signNotify(secret: string, body: string, now: number) {
  const time = Math.floor(now / 1000);
  return `t=${time},v1=${await signText(secret, `${time}.${body}`)}`;
}

/** Whether a notify call is signed with the secret, for this body, within NOTIFY_MAX_AGE_SECONDS of `now`. */
export async function verifyNotify(secret: string, header: string | null, body: string, now: number) {
  const match = /^t=(\d{1,12}),v1=([A-Za-z0-9_-]{1,128})$/.exec(header ?? "");
  if (secret.length < MIN_REALTIME_SECRET_LENGTH || !match) return false;
  if (Math.abs(Math.floor(now / 1000) - Number(match[1])) > NOTIFY_MAX_AGE_SECONDS) return false;
  return signatureMatches(secret, `${match[1]}.${body}`, match[2]);
}

/** A hint the protocol allows: a short kind and IDs, nothing else. Anything else is null. */
export function readHint(value: unknown): LiveHint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { kind, projectId, users, from, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof kind !== "string" || !KIND.test(kind)) return null;
  const hint: LiveHint = { kind: kind as LiveHintKind };
  for (const [name, field] of [
    ["projectId", projectId],
    ["from", from],
  ] as const) {
    if (field === undefined) continue;
    if (!isId(field)) return null;
    hint[name] = field;
  }
  if (users !== undefined) {
    if (!Array.isArray(users) || users.length > 2 || !users.every(isId)) return null;
    hint.users = users;
  }
  return JSON.stringify(hint).length <= HINT_MAX_LENGTH ? hint : null;
}

/** A notify call's people, each once, and its hint; null when the body isn't one. */
export function readNotifyCall(body: string): NotifyCall | null {
  try {
    const call = JSON.parse(body) as { to?: unknown; hint?: unknown };
    if (!Array.isArray(call.to) || call.to.length === 0 || call.to.length > NOTIFY_MAX_PEOPLE || !call.to.every(isId)) return null;
    const hint = readHint(call.hint);
    return hint ? { to: [...new Set(call.to)], hint } : null;
  } catch {
    return null;
  }
}

/** The message that passes a hint to a tab. */
export function hintMessage(hint: LiveHint) {
  return JSON.stringify({ type: "hint", hint } satisfies LiveMessage);
}

/** A signal the protocol allows: who it's from, who it's for and some data, not too long. Anything else is null. */
export function readSignal(value: unknown): LiveSignal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { from, to, data, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || !isId(from) || (to !== undefined && !isId(to))) return null;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const signal: LiveSignal = { from, ...(to === undefined ? {} : { to }), data: data as Record<string, unknown> };
  return JSON.stringify(signal).length <= SIGNAL_MAX_LENGTH ? signal : null;
}

/** The message that carries a signal, from a tab to the Worker and from the Worker to the other devices. */
export function signalMessage(signal: LiveSignal) {
  return JSON.stringify({ type: "signal", signal } satisfies LiveMessage);
}

/** What the Worker passes on to a person's other sockets when one of them sends `text`: a signal, or null for anything else. */
export function passOn(text: string) {
  // Longer than any signal: not worth parsing.
  if (text.length > SIGNAL_MAX_LENGTH + 64) return null;
  const message = readLiveMessage(text);
  return message && message !== PONG && message.type === "signal" ? signalMessage(message.signal) : null;
}

/** The connection servers in a hello, or undefined when it has none a tab can use. */
function readIceServers(value: unknown): IceServer[] | undefined {
  if (!Array.isArray(value) || value.length > 10) return undefined;
  const servers: IceServer[] = [];
  for (const entry of value) {
    const { urls, username, credential } = (entry ?? {}) as Record<string, unknown>;
    if (!Array.isArray(urls) || !urls.every((url) => typeof url === "string" && /^(?:stun|turns?):/.test(url))) return undefined;
    servers.push({ urls, ...(typeof username === "string" ? { username } : {}), ...(typeof credential === "string" ? { credential } : {}) });
  }
  return servers;
}

/** A message from the Worker, as a tab reads it: hello, a hint, a signal, a pong, or null for anything else. */
export function readLiveMessage(text: string): LiveMessage | typeof PONG | null {
  if (text === PONG) return PONG;
  try {
    const message = JSON.parse(text) as { type?: unknown; hint?: unknown; signal?: unknown; ice?: unknown };
    if (message.type === "hello") {
      const ice = readIceServers(message.ice);
      return ice ? { type: "hello", ice } : { type: "hello" };
    }
    if (message.type === "signal") {
      const signal = readSignal(message.signal);
      return signal ? { type: "signal", signal } : null;
    }
    if (message.type !== "hint") return null;
    const hint = readHint(message.hint);
    return hint ? { type: "hint", hint } : null;
  } catch {
    return null;
  }
}
