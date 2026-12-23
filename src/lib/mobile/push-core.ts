// Push messages to the Android app (#689), the rules: Firebase's settings, the two messages AI Multi sends, how long
// a phone waits for the next one, and what Firebase's answers mean. No server imports, so it's unit tested with plain
// Node; src/lib/mobile/fcm.ts talks to Firebase, and push-server.ts keeps the addresses and sends. The app's side of
// the contract is its ARCHITECTURE.md, "Push messages" (SamuelPinoP/Multi#742).

/**
 * A phone hears of a change at once, then at most once more per window: of every change made during it, at its end.
 * The app waits two seconds after a message for more before it syncs, so a burst of changes costs one sync or two.
 */
export const PHONE_PUSH_WINDOW_MS = 30_000;

/** The message's `type`, which the app syncs for, and its collapse key: a phone that was off gets one, not all it missed. */
export const CHANGED = "changed";

/** The `type` of the message about a new message in a project's chat (#746). */
export const CHAT = "chat";

/** What the service account may do with its access token: send messages, nothing else. */
export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

const GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token";
const FCM_URL = "https://fcm.googleapis.com";

/** An address the app sends: a Firebase installation ID (22 characters), with room for what Firebase may use later. */
const ADDRESS = /^[A-Za-z0-9_:-]{1,255}$/;

export type PushSettings = {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  /** The key's ID, which Google uses to pick the key that checks the signature. */
  keyId: string | null;
  /** Where the service account's signed request is exchanged for an access token. */
  tokenUri: string;
  /** Firebase Cloud Messaging's API, without a trailing slash: Google's, or the e2e stand-in's. */
  fcmUrl: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function httpAddress(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * Firebase's settings: FIREBASE_SERVICE_ACCOUNT holds the key file of a service account of the Firebase project the
 * app is built with (its google-services.json), as JSON. FCM_API_URL is for tests only. Null while push messages are
 * off: unset, or not a service account's key. Off, sync answers `push: false` and keeps no address.
 */
export function pushSettings(env: Record<string, string | undefined>): PushSettings | null {
  const text = env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!text) return null;
  let account: unknown;
  try {
    account = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(account) || account.type !== "service_account") return null;
  const { project_id: projectId, client_email: clientEmail, private_key: privateKey, private_key_id: keyId } = account;
  if (typeof projectId !== "string" || !/^[a-z0-9-]{1,63}$/.test(projectId)) return null;
  if (typeof clientEmail !== "string" || !clientEmail.includes("@")) return null;
  if (typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) return null;
  const tokenUri = account.token_uri === undefined ? GOOGLE_TOKEN_URI : httpAddress(account.token_uri);
  const fcmUrl = env.FCM_API_URL?.trim() ? httpAddress(env.FCM_API_URL) : FCM_URL;
  if (!tokenUri || !fcmUrl) return null;
  return { projectId, clientEmail, privateKey, keyId: typeof keyId === "string" && keyId ? keyId : null, tokenUri, fcmUrl };
}

/** The address a sync sent, or null when it sent none or one that can't be an address, which changes nothing. */
export function readPushAddress(value: string | null) {
  return value !== null && ADDRESS.test(value) ? value : null;
}

/** A message for FCM's send. Neither kind has a notification part, or anything a person wrote: the app decides what to show. */
export type PushMessage = { message: { fid: string; data: Record<string, string>; android: { collapse_key: string } | { priority: "high" } } };

/** What AI Multi sends a phone when something that syncs changed: only that, never what, and no notification (the app's ARCHITECTURE.md). */
export function changedMessage(address: string): PushMessage {
  return { message: { fid: address, data: { type: CHANGED }, android: { collapse_key: CHANGED } } };
}

/**
 * What it sends for each new message in a project's chat (#746): whose chat it is, never the message or who wrote it. The
 * app shows a notification for it, so its priority is high, which reaches a sleeping phone. It has no collapse key:
 * Firebase slows messages that have one down to one every 3 minutes after the first 20, and people chat faster.
 */
export function chatMessage(address: string, projectId: string): PushMessage {
  return { message: { fid: address, data: { type: CHAT, projectId }, android: { priority: "high" } } };
}

/** The claims of the service account's signed request for an access token (RFC 7523), good for an hour. */
export function assertionClaims(settings: Pick<PushSettings, "clientEmail" | "tokenUri">, now: number) {
  const issuedAt = Math.floor(now / 1000);
  return { iss: settings.clientEmail, scope: FCM_SCOPE, aud: settings.tokenUri, iat: issuedAt, exp: issuedAt + 3600 };
}

/** Where a message goes: FCM's HTTP v1 send for the project. */
export function sendUrl(settings: Pick<PushSettings, "fcmUrl" | "projectId">) {
  return `${settings.fcmUrl}/v1/projects/${encodeURIComponent(settings.projectId)}/messages:send`;
}

/**
 * What Firebase's answer to a message means: `sent`; `gone` when the address won't work again (the app was
 * uninstalled or signed out of Firebase, or it isn't an address), so it's forgotten; `unauthorized` when the access
 * token has expired; `failed` otherwise, such as a quota, an outage or settings of another project, which the next
 * change tries again. `code` is Firebase's error code, for the log.
 */
export function readSendAnswer(status: number, body: unknown): { outcome: "sent" | "gone" | "unauthorized" | "failed"; code: string | null } {
  if (status >= 200 && status < 300) return { outcome: "sent", code: null };
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  const details = Array.isArray(error.details) ? error.details.filter(isRecord) : [];
  const code = details.map((detail) => detail.errorCode).find((value): value is string => typeof value === "string") ?? (typeof error.status === "string" ? error.status : null);
  if (status === 401) return { outcome: "unauthorized", code };
  if (code === "UNREGISTERED") return { outcome: "gone", code };
  // INVALID_ARGUMENT means a bad address only when the field it names is the address: the messages themselves are fixed.
  const badAddress = details.some(
    (detail) => Array.isArray(detail.fieldViolations) && detail.fieldViolations.some((violation) => isRecord(violation) && (violation.field === "message.fid" || violation.field === "message.token")),
  );
  if (status === 400 && badAddress) return { outcome: "gone", code };
  return { outcome: "failed", code };
}
