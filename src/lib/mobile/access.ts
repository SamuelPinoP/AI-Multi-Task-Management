// Who a request to the Android app's API (#688) comes from (#687): its bearer token, which must be
// signed for /api/mobile, and the grant behind it, which the person can revoke on Connected apps at
// any moment. Every request checks both, so a phone that was disconnected gets 401 on its next
// request, trades its refresh token, gets invalid_grant and signs out. AI apps' tokens, bound to
// /api/mcp, get 401 here, as the app's tokens do on /api/mcp. A plain function with the database and
// the clock passed in, so tests need no server.
import { mcpTokenSecret, verifyAccessToken } from "@/lib/mcp/access-token";
import { checkGrant, type GrantCheckDb } from "@/lib/mcp/grants";
import { mobileResource, oauthOrigin } from "@/lib/mcp/oauth";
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
  /** Who changes are made as: the person, via the app. */
  actor: WriteActor;
};

export type MobileAccess = { ok: true; caller: MobileCaller } | { ok: false; response: Response };

const NO_STORE = { "Cache-Control": "no-store" };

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
 * Checks a request to the app's API. 404 while MOBILE_APP_ENABLED is off, like everything of the
 * app's; 401 without a token for /api/mobile or with a grant that no longer stands.
 */
export async function authorizeMobileRequest(
  request: Request,
  { env, db, now = new Date() }: { env: Env; db: GrantCheckDb; now?: Date },
): Promise<MobileAccess> {
  if (!isMobileAppEnabled(env)) return { ok: false, response: Response.json({ error: "Not found" }, { status: 404 }) };
  const secret = mcpTokenSecret(env);
  if (!secret) {
    // The deploy check refuses this combination, so it only happens on a server set up by hand.
    console.error("mobile_misconfigured", { missing: "MCP_TOKEN_SECRET" });
    return { ok: false, response: Response.json({ error: "Sign-in isn't set up on this server." }, { status: 503, headers: NO_STORE }) };
  }

  const token = bearerToken(request);
  if (!token) return { ok: false, response: unauthorized(null) };
  const resource = mobileResource(oauthOrigin(env, request.headers, request.url));
  const check = verifyAccessToken(token, { secret, resource, now });
  if (!check.ok) {
    return { ok: false, response: unauthorized(check.reason === "expired" ? "The access token expired." : "The access token isn't for this API.") };
  }

  const { userId, grantId, clientId, scopes } = check.claims;
  const grant = await checkGrant(db, { userId, grantId, scopes }, now);
  if (!grant) return { ok: false, response: unauthorized("The app isn't connected any more.") };
  return { ok: true, caller: { userId, grantId, clientId, scopes, timeZone: grant.timeZone, actor: grant.actor } };
}
