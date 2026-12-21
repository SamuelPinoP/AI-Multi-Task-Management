// Firebase Cloud Messaging's HTTP v1 API, for push messages to the Android app (#689). The service account signs a
// request for an access token (RFC 7523) with node:crypto, so there's no Google SDK; the token is kept until a minute
// before it expires, and each message is one request. fetch and the clock are passed in, so unit tests use a fake
// Firebase (fcm.test.ts); push-server.ts makes the one the server uses. Logs name statuses and Firebase's codes, never
// an address or a token.
import { createPrivateKey, sign } from "node:crypto";
import { assertionClaims, changedMessage, readSendAnswer, sendUrl, type PushSettings } from "@/lib/mobile/push-core";

/** How long one call to Google may take. Messages go after the response, so nobody waits for them. */
const TIMEOUT_MS = 5_000;
/** A token is used until a minute before Google says it expires. */
const TOKEN_MARGIN_MS = 60_000;

/** Sends a phone the "changed" message: `gone` means its address won't work again, so it's forgotten. */
export type PushSender = (address: string) => Promise<"sent" | "gone" | "failed">;

type Options = { fetch?: typeof globalThis.fetch; now?: () => number };

/** A signed JWT (RS256) for Google's token endpoint. */
export function signedAssertion(settings: PushSettings, now: number) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT", ...(settings.keyId ? { kid: settings.keyId } : {}) });
  const unsigned = `${header}.${encode(assertionClaims(settings, now))}`;
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), createPrivateKey(settings.privateKey)).toString("base64url");
  return `${unsigned}.${signature}`;
}

class GoogleError extends Error {
  constructor(
    readonly step: "token" | "send",
    readonly status: number,
  ) {
    super(`Google answered ${status} to ${step}`);
    this.name = "GoogleError";
  }
}

export function fcmSender(settings: PushSettings, { fetch = globalThis.fetch, now = Date.now }: Options = {}): PushSender {
  let token: { value: string; expiresAt: number } | null = null;
  // Messages sent at once share one request for a token.
  let asking: Promise<string> | null = null;

  async function askForToken() {
    const response = await fetch(settings.tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(settings, now()) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new GoogleError("token", response.status);
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string" || !body.access_token) throw new GoogleError("token", response.status);
    const seconds = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
    token = { value: body.access_token, expiresAt: now() + seconds * 1000 };
    return token.value;
  }

  function accessToken() {
    if (token && token.expiresAt - TOKEN_MARGIN_MS > now()) return Promise.resolve(token.value);
    asking ??= askForToken().finally(() => {
      asking = null;
    });
    return asking;
  }

  const post = async (address: string) =>
    fetch(sendUrl(settings), {
      method: "POST",
      headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify(changedMessage(address)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  return async function send(address) {
    try {
      let response = await post(address);
      let answer = readSendAnswer(response.status, await response.json().catch(() => null));
      if (answer.outcome === "unauthorized") {
        // Revoked or expired before its time: one more try with a new token.
        token = null;
        response = await post(address);
        answer = readSendAnswer(response.status, await response.json().catch(() => null));
      }
      if (answer.outcome === "sent" || answer.outcome === "gone") return answer.outcome;
      console.error("phone_push_failed", { status: response.status, code: answer.code });
      return "failed";
    } catch (error) {
      console.error("phone_push_failed", error instanceof GoogleError ? { step: error.step, status: error.status } : { error: error instanceof Error ? error.name : "UnknownError" });
      return "failed";
    }
  };
}
