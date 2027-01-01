// Who a request to the Android app's API (#688, #715), or to a route of the website's that is open to
// the app (#786, website-api-core.ts), comes from (#687): its bearer token, which must be signed for
// /api/mobile, and the grant behind it, which the person can revoke on Connected apps at any moment.
// Every request checks both, so a phone that was disconnected gets 401 on its next request, trades its
// refresh token, gets invalid_grant and signs out. AI apps' tokens, bound to /api/mcp, get 401 here,
// as the app's tokens do on /api/mcp. A plain function with the database and the clock passed in, so
// tests need no server.
import { mcpTokenSecret, verifyAccessToken } from "@/lib/mcp/access-token";
import { checkGrant, type GrantCheckDb } from "@/lib/mcp/grants";
import { mobileResource, signInOrigin } from "@/lib/mcp/oauth";
import { isMobileAppEnabled } from "@/lib/mobile/app";
import type { WriteActor } from "@/lib/writes";

type Env = Record<string, string | undefined>;

/** The person a request acts for, through which grant, with what the token allows. */
export type MobileCaller = {
  userId: string;
  grantId: string;
  clientId: string;
  /** "read", and "write" when the person let the app make changes. */
  scopes: string[];
  timeZone: string;
  /** Never null: the app connects to no account that still has to confirm its email. */
  emailVerifiedAt: Date;
  /** Who changes are made as: the person, via the app. */
  actor: WriteActor;
};

export type MobileAccess = { ok: true; caller: MobileCaller } | { ok: false; response: Response };

const NO_STORE = { "Cache-Control": "no-store" };

/** Why a change from a connection that may only read is refused: sync's per change, the assistant's Apply as a 403. */
export const READ_ONLY_MESSAGE = "AI Multi lets this app only read. Disconnect it on AI Multi and connect it again to make changes here.";

/**
 * The answer while the switch is off: 404 with no `error`, as an AI Multi from before the app's API answers an
 * address it doesn't know. The app reads it as "this AI Multi doesn't sync", or "has no assistant for the app";
 * a 404 with an `error` means that a chat or a proposal is gone (#715).
 */
function switchedOff() {
  return new Response(null, { status: 404, headers: NO_STORE });
}

/** RFC 6750's answer to a request without a usable token: 401 with a Bearer challenge. */
function unauthorized(description: string | null) {
  const challenge = description ? `Bearer realm="AI Multi", error="invalid_token", error_description="${description}"` : 'Bearer realm="AI Multi"';
  return Response.json(
    { error: description ? "invalid_token" : "unauthorized", ...(description ? { error_description: description } : {}) },
    { status: 401, headers: { "WWW-Authenticate": challenge, ...NO_STORE } },
  );
}

/** The token from `Authorization: Bearer <token>`, or null. */
function bearerToken(request: Request) {
  const match = /^Bearer[ ]+([A-Za-z0-9._~+/-]+=*)[ ]*$/i.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

/**
 * Checks a request of the app's. 404 while MOBILE_APP_ENABLED is off, like everything of the
 * app's; 401 without a token for /api/mobile or with a grant that no longer stands. A request that
 * makes changes in one go, such as applying the assistant's proposal, asks for the `write` scope:
 * 403 when the person let the app only read.
 */
export async function authorizeMobileRequest(
  request: Request,
  { env, db, now = new Date(), scope = "read" }: { env: Env; db: GrantCheckDb; now?: Date; scope?: "read" | "write" },
): Promise<MobileAccess> {
  if (!isMobileAppEnabled(env)) return { ok: false, response: switchedOff() };
  const secret = mcpTokenSecret(env);
  if (!secret) {
    // The deploy check refuses this combination, so it only happens on a server set up by hand.
    console.error("mobile_misconfigured", { missing: "MCP_TOKEN_SECRET" });
    return { ok: false, response: Response.json({ error: "Sign-in isn't set up on this server." }, { status: 503, headers: NO_STORE }) };
  }

  const token = bearerToken(request);
  if (!token) return { ok: false, response: unauthorized(null) };
  const resource = mobileResource(signInOrigin(env, request.headers, request.url));
  const check = verifyAccessToken(token, { secret, resource, now });
  if (!check.ok) {
    return { ok: false, response: unauthorized(check.reason === "expired" ? "The access token expired." : "The access token isn't for this API.") };
  }

  const { userId, grantId, clientId, scopes } = check.claims;
  const grant = await checkGrant(db, { userId, grantId, scopes }, now);
  if (!grant) return { ok: false, response: unauthorized("The app isn't connected any more.") };
  if (!scopes.includes(scope)) return { ok: false, response: Response.json({ error: READ_ONLY_MESSAGE }, { status: 403, headers: NO_STORE }) };
  return { ok: true, caller: { userId, grantId, clientId, scopes, ...grant } };
}
