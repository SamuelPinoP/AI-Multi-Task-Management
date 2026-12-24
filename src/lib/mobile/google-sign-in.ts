// The Android app signs in with Google in one tap (#725): Android's account sheet (Credential
// Manager) gives the app an ID token, and AI Multi trades it for the same tokens its OAuth sign-in
// gives the app (#687), with no browser and no consent page. As plain (Request) => Response
// functions with the tables, Google's signature check, the account lookup, the rate limiter and the
// clock passed in, like sign-in's other endpoints (src/lib/mcp/oauth-server.ts).
//
// 1. POST /api/mobile/google/nonce gives a nonce for one sign-in, valid for NONCE_SECONDS.
// 2. The app asks Credential Manager for an ID token for the server's client (the metadata's
//    google_sign_in.server_client_id) with that nonce.
// 3. POST /api/mobile/google with client_id (the app's registration), id_token and scope checks the
//    token's signature against Google's keys, its claims (checkIdToken), that Google gave it to the
//    app (its azp is one of GOOGLE_ANDROID_CLIENT_IDS) and uses up the nonce. It then signs in,
//    links or creates the account as web sign-in does (planGoogleSignIn) and answers as the token
//    endpoint does, in the grant the consent page would join. Refreshing is the token endpoint's job.
import type { PrismaClient } from "@prisma/client";
import type { AccountIdentity } from "@/lib/account-name";
import { checkIdToken, randomUrlSafe, type GoogleIdentity, type GoogleSignInError } from "@/lib/google-auth-core";
import type { IdTokenSignature } from "@/lib/google-id-token";
import { mcpTokenSecret } from "@/lib/mcp/access-token";
import { appAudience, CLIENT_ID_PREFIX, hashSecret, mobileResource, signInOrigin, redirectAddress, requestedScopes } from "@/lib/mcp/oauth";
import {
  authenticateClient,
  connectDevice,
  firstLimitReached,
  NO_STORE,
  oauthError,
  one,
  readClientCredentials,
  readForm,
  tooManyRequests,
  type RateLimit,
} from "@/lib/mcp/oauth-server";
import type { OAuthStore } from "@/lib/mcp/oauth-store";
import { MOBILE_APP_NAME } from "@/lib/mobile/app";
import { MOBILE_GOOGLE_ERRORS, mobileGoogleSignIn, NONCE_SECONDS, type MobileGoogleError } from "@/lib/mobile/google-sign-in-core";
import { clientIpFrom, RATE_LIMITS } from "@/lib/rate-limit-core";

type Env = Record<string, string | undefined>;

/** The nonces given out: only their SHA-256 is kept. */
export type NonceStore = {
  create(nonceHash: string, expiresAt: Date): Promise<void>;
  /** Uses up a nonce that hasn't expired. False when there's no such nonce, it expired, or a request a moment earlier used it. */
  consume(nonceHash: string, now: Date): Promise<boolean>;
};

export function prismaNonceStore(db: Pick<PrismaClient, "googleSignInNonce">): NonceStore {
  return {
    async create(nonceHash, expiresAt) {
      await db.googleSignInNonce.create({ data: { nonceHash, expiresAt } });
    },
    async consume(nonceHash, now) {
      const { count } = await db.googleSignInNonce.deleteMany({ where: { nonceHash, expiresAt: { gt: now } } });
      return count === 1;
    },
  };
}

/** The account for a Google identity, as web sign-in finds, links or makes it (accountForGoogleIdentity in src/lib/google-auth.ts). */
export type GoogleAccountFinder = (
  identity: GoogleIdentity,
  request: { ip: string | null },
) => Promise<{ userId: string; created: boolean; account: AccountIdentity } | { error: GoogleSignInError } | { retryAfterSeconds: number }>;

export type MobileGoogleSignInDeps = {
  env: Env;
  store: Pick<OAuthStore, "findClient" | "connect">;
  nonces: NonceStore;
  /** Checks the ID token's signature against Google's keys (src/lib/google-id-token.ts). */
  verifyIdToken: (idToken: string) => Promise<IdTokenSignature>;
  accountFor: GoogleAccountFinder;
  rateLimit: RateLimit;
  now?: () => Date;
};

const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

/** A refusal the app can explain: an OAuth error answer with one of MOBILE_GOOGLE_ERRORS. */
function refuse(error: MobileGoogleError) {
  return Response.json({ error, error_description: MOBILE_GOOGLE_ERRORS[error] }, { status: 400, headers: NO_STORE });
}

/** What web sign-in's refusals are, as the app's. */
const ACCOUNT_ERRORS: Partial<Record<GoogleSignInError, MobileGoogleError>> = {
  "google-account-exists": "account_exists",
  "google-signup-disabled": "signup_disabled",
  "google-unverified": "unverified_email",
};

export function createMobileGoogleSignIn(deps: MobileGoogleSignInDeps) {
  const { env, store, nonces } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    /** A nonce for one sign-in. Anyone may ask, so it counts against the network, as sign-in's other open endpoints do. */
    async nonce(request: Request): Promise<Response> {
      if (!mobileGoogleSignIn(env)) return notFound();
      const limited = await firstLimitReached(deps.rateLimit, [[RATE_LIMITS.oauthIp, clientIpFrom(request.headers)]]);
      if (limited) return limited;
      const nonce = randomUrlSafe();
      await nonces.create(hashSecret(nonce), new Date(now().getTime() + NONCE_SECONDS * 1000));
      return Response.json({ nonce, expires_in: NONCE_SECONDS }, { headers: NO_STORE });
    },

    /** Trades Google's ID token for the app's tokens. */
    async signIn(request: Request): Promise<Response> {
      const google = mobileGoogleSignIn(env);
      if (!google) return notFound();
      const secret = mcpTokenSecret(env);
      if (!secret) {
        console.error("mcp_misconfigured", { missing: "MCP_TOKEN_SECRET" });
        return oauthError("server_error", "Sign-in isn't set up on this server.", 503);
      }
      const form = await readForm(request);
      if (!form) return oauthError("invalid_request", "Send the request as application/x-www-form-urlencoded.");
      const credentials = readClientCredentials(request, form);
      if ("problem" in credentials) return oauthError("invalid_request", credentials.problem);
      // Every try counts against its network, as logging in does.
      const ip = clientIpFrom(request.headers);
      const limited = await firstLimitReached(deps.rateLimit, [[RATE_LIMITS.loginIp, ip]]);
      if (limited) return limited;

      // Only the Android app's own registration: its addresses are all its scheme (appAudience).
      const client = credentials.clientId.startsWith(CLIENT_ID_PREFIX) ? await store.findClient(credentials.clientId) : null;
      if (!client || appAudience(client.redirectUris) !== "mobile") {
        return oauthError("invalid_client", `Only ${MOBILE_APP_NAME}'s own registration signs in with Google. Register it again.`, 401);
      }
      const unauthenticated = await authenticateClient(store, credentials);
      if (unauthenticated) return unauthenticated;
      const idToken = one(form, "id_token");
      if (!idToken) return oauthError("invalid_request", "id_token is required, once.");
      const scope = one(form, "scope");
      if (scope === undefined) return oauthError("invalid_request", "scope was sent more than once.");
      const scopes = requestedScopes(scope);
      if (!scopes) return oauthError("invalid_scope", "scope may hold read, write and offline_access.");

      const at = now();
      const signed = await deps.verifyIdToken(idToken);
      if (!signed.ok) {
        if (signed.reason === "keys-unavailable") return oauthError("server_error", "AI Multi couldn't reach Google to check the sign-in. Try again in a moment.", 503);
        console.warn("mobile_google_refused", { reason: signed.reason });
        return refuse("invalid_grant");
      }
      const { claims } = signed;
      // The nonce is checked by using it up, below; here it only has to be there.
      const nonce = typeof claims.nonce === "string" ? claims.nonce : "";
      const checked = checkIdToken(claims, { clientId: google.serverClientId, nonce, now: at });
      if (!checked.ok) {
        console.warn("mobile_google_refused", { reason: checked.reason });
        if (checked.reason === "nonce") return refuse("invalid_nonce");
        return refuse(checked.reason === "unverified-email" ? "unverified_email" : "invalid_grant");
      }
      // Google names the Android client it gave the token to, which only the app's ID and signing key get.
      if (typeof claims.azp !== "string" || !google.androidClientIds.includes(claims.azp)) {
        console.warn("mobile_google_refused", { reason: "azp" });
        return refuse("unauthorized_client");
      }
      // Used once: a copied token can't sign in again, even within its hour.
      if (!(await nonces.consume(hashSecret(nonce), at))) return refuse("invalid_nonce");

      const account = await deps.accountFor(checked.identity, { ip });
      // Too many new accounts from this network, as with sign-up.
      if ("retryAfterSeconds" in account) return tooManyRequests(account.retryAfterSeconds);
      if ("error" in account) return refuse(ACCOUNT_ERRORS[account.error] ?? "invalid_grant");
      // Each sign-in adds a device, as Allow on the consent page does, so it counts the same way.
      const accountLimited = await firstLimitReached(deps.rateLimit, [
        [RATE_LIMITS.oauthAccount, account.userId],
        [RATE_LIMITS.oauthClient, client.id],
      ]);
      if (accountLimited) return accountLimited;

      return connectDevice(store, {
        secret,
        at,
        codeHash: null,
        userId: account.userId,
        account: account.account,
        clientId: client.id,
        // As the consent page names the app and its address (oauth-server.ts, prepareConsent).
        clientName: MOBILE_APP_NAME,
        clientAddress: redirectAddress(client.redirectUris[0]),
        scopes,
        resource: mobileResource(signInOrigin(env, request.headers, request.url)),
      });
    },
  };
}
