// Whether an ID token was signed by Google (#725). Web sign-in gets its ID token straight from
// Google's token endpoint, so it checks only the claims (google-auth-core.ts, readIdToken). The
// Android app's comes from the phone, so its RS256 signature is checked too, against Google's
// published keys, with node:crypto alone. The claims are checked afterwards by checkIdToken.
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";

/** Google's public keys, as JSON Web Keys. */
export const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";

/** Google's tokens are about 1 KB; anything far bigger isn't one. */
const MAX_TOKEN_LENGTH = 8 * 1024;
/** A key the cache doesn't know is looked for again at most this often: Google publishes a key before it signs with it. */
export const UNKNOWN_KEY_REFETCH_MS = 60 * 1000;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type IdTokenSignature =
  | { ok: true; claims: Record<string, unknown> }
  /** Not a signed token (`malformed`), not signed by any of Google's keys (`signature`), or Google's keys couldn't be fetched. */
  | { ok: false; reason: "malformed" | "signature" | "keys-unavailable" };

/** How long Cache-Control lets the keys be kept, in seconds: its max-age, or 0 without one or with no-store or no-cache. */
export function maxAgeSeconds(cacheControl: string | null) {
  const directives = (cacheControl ?? "").toLowerCase().split(",").map((part) => part.trim());
  if (directives.includes("no-store") || directives.includes("no-cache")) return 0;
  const maxAge = directives.find((part) => part.startsWith("max-age="));
  const seconds = maxAge ? Number(maxAge.slice("max-age=".length)) : 0;
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 0;
}

/** The RSA signing keys of a JWKS document by `kid`; anything else in it is left out. */
export function readJwks(document: unknown): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  const list = document && typeof document === "object" ? (document as { keys?: unknown }).keys : null;
  if (!Array.isArray(list)) return keys;
  for (const jwk of list as Array<Record<string, unknown>>) {
    if (!jwk || typeof jwk !== "object" || jwk.kty !== "RSA" || typeof jwk.kid !== "string" || typeof jwk.n !== "string" || typeof jwk.e !== "string") continue;
    if ((jwk.alg !== undefined && jwk.alg !== "RS256") || (jwk.use !== undefined && jwk.use !== "sig")) continue;
    try {
      keys.set(jwk.kid, createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e } as JsonWebKey, format: "jwk" }));
    } catch {
      // A key Node can't read can't have signed anything we accept.
    }
  }
  return keys;
}

/** A token's three parts, when its header says RS256 and names a key. */
export function readSignedToken(token: unknown) {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => BASE64URL.test(part))) return null;
  try {
    const header: unknown = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const claims: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (!header || typeof header !== "object" || !claims || typeof claims !== "object" || Array.isArray(claims)) return null;
    const { alg, kid } = header as { alg?: unknown; kid?: unknown };
    // Only RS256, which is all Google signs with: never "none", and never a key chosen by the token.
    if (alg !== "RS256" || typeof kid !== "string" || !kid) return null;
    return { kid, signed: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], "base64url"), claims: claims as Record<string, unknown> };
  } catch {
    return null;
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Google's keys, fetched when first needed and kept as long as Google's Cache-Control allows (a few
 * hours). A key it doesn't know makes it look again, at most once a minute, since Google publishes
 * a new key before signing with it. One per server, so each instance fetches the keys a few times a day.
 */
export function createGoogleKeys({ url = GOOGLE_CERTS_URL, fetch = globalThis.fetch, now = Date.now }: { url?: string; fetch?: Fetch; now?: () => number } = {}) {
  let cached: { keys: Map<string, KeyObject>; fetchedAt: number; expiresAt: number } | null = null;
  let inFlight: Promise<boolean> | null = null;

  async function load() {
    try {
      // Vercel functions have short time limits; give up on a slow answer.
      const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) {
        console.error(`Google sign-in: Google's keys answered ${response.status}.`);
        return false;
      }
      const keys = readJwks(await response.json());
      if (keys.size === 0) {
        console.error("Google sign-in: Google's keys had no RSA signing key.");
        return false;
      }
      const at = now();
      cached = { keys, fetchedAt: at, expiresAt: at + maxAgeSeconds(response.headers.get("cache-control")) * 1000 };
      return true;
    } catch (error) {
      console.error("Google sign-in: Google's keys couldn't be fetched.", error instanceof Error ? error.name : "");
      return false;
    }
  }

  /** Fetches the keys, once for every request waiting at the same moment. */
  function refresh() {
    inFlight ??= load().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return {
    /** The key named `kid`; null when Google has no such key, "unavailable" when its keys couldn't be fetched. */
    async key(kid: string): Promise<KeyObject | null | "unavailable"> {
      const at = now();
      const fresh = cached !== null && at < cached.expiresAt;
      const known = fresh ? cached!.keys.get(kid) : undefined;
      if (known) return known;
      // Stale, or fresh but without this key and not looked at in the last minute: ask Google again.
      if (!fresh || at - cached!.fetchedAt >= UNKNOWN_KEY_REFETCH_MS) {
        if (!(await refresh())) return "unavailable";
      }
      return cached?.keys.get(kid) ?? null;
    },
  };
}

export type GoogleKeys = ReturnType<typeof createGoogleKeys>;

/** The token's claims when Google signed it, with RS256 and one of its current keys. The claims themselves are checked by checkIdToken. */
export async function verifyGoogleIdToken(token: unknown, keys: Pick<GoogleKeys, "key">): Promise<IdTokenSignature> {
  const parsed = readSignedToken(token);
  if (!parsed) return { ok: false, reason: "malformed" };
  const key = await keys.key(parsed.kid);
  if (key === "unavailable") return { ok: false, reason: "keys-unavailable" };
  if (!key || !verify("RSA-SHA256", Buffer.from(parsed.signed), key, parsed.signature)) return { ok: false, reason: "signature" };
  return { ok: true, claims: parsed.claims };
}
