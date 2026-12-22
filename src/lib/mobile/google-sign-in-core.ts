// The Android app's Google sign-in (#725): its switch, its addresses, how the app finds it, and the
// answers it can get. The endpoints are in google-sign-in.ts. The contract with the app is
// SamuelPinoP/Multi#850; the README's "The Android app" describes it.
import { googleSignInConfig } from "@/lib/google-auth-core";
import { isMobileAppEnabled, MOBILE_API_PATH } from "@/lib/mobile/app";

type Env = Record<string, string | undefined>;

/** Where the app asks for a nonce, then trades Google's ID token for its tokens. */
export const MOBILE_GOOGLE_PATHS = {
  signIn: `${MOBILE_API_PATH}/google`,
  nonce: `${MOBILE_API_PATH}/google/nonce`,
} as const;

/** How long a nonce lasts: long enough to pick an account on the phone, short enough that a stolen one goes stale. */
export const NONCE_SECONDS = 5 * 60;

/**
 * The Android OAuth clients in Google Cloud whose ID tokens may sign in (a token's `azp`), one per
 * build: the app's ID with its signing key's SHA-1, for release and for debug. Not secret.
 */
export function googleAndroidClientIds(env: Env) {
  return [
    ...new Set(
      (env.GOOGLE_ANDROID_CLIENT_IDS ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
}

export type MobileGoogleSignIn = {
  /** Web sign-in's client (GOOGLE_CLIENT_ID): the app asks Google for an ID token whose audience is this one. */
  serverClientId: string;
  androidClientIds: string[];
  certsUrl: string;
};

/**
 * The app's Google sign-in, or null while it's off: it needs the app (MOBILE_APP_ENABLED), Google
 * sign-in (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) and the app's Android clients
 * (GOOGLE_ANDROID_CLIENT_IDS). Off, both endpoints answer 404 and the metadata doesn't offer it.
 */
export function mobileGoogleSignIn(env: Env): MobileGoogleSignIn | null {
  if (!isMobileAppEnabled(env)) return null;
  const google = googleSignInConfig(env);
  const androidClientIds = googleAndroidClientIds(env);
  if (!google || androidClientIds.length === 0) return null;
  return { serverClientId: google.clientId, androidClientIds, certsUrl: google.certsUrl };
}

/**
 * What sign-in's metadata (RFC 8414) adds for the app while its Google sign-in is on, so the app
 * learns from the server whether to offer it and which client to ask Google for, and no build needs
 * the client ID. An extension field; other apps ignore it.
 */
export function googleSignInMetadata(env: Env, origin: string) {
  const google = mobileGoogleSignIn(env);
  if (!google) return {};
  return {
    google_sign_in: {
      server_client_id: google.serverClientId,
      nonce_endpoint: `${origin}${MOBILE_GOOGLE_PATHS.nonce}`,
      token_endpoint: `${origin}${MOBILE_GOOGLE_PATHS.signIn}`,
    },
  };
}

/**
 * Why a Google sign-in from the app was refused, as the `error` of an OAuth error answer (RFC 6749,
 * section 5.2, with extension codes), each with words the app can show as they are. The app may
 * also explain them its own way by code.
 */
export const MOBILE_GOOGLE_ERRORS = {
  /** The ID token isn't one: badly formed, not signed by Google, for another audience or issuer, or expired. */
  invalid_grant: "Google sign-in didn't work. Try again.",
  /** Google gave the token to another app (its `azp` isn't in GOOGLE_ANDROID_CLIENT_IDS). */
  unauthorized_client: "This app can't sign in with Google on this AI Multi.",
  /** The token's nonce isn't one AI Multi gave out, expired, or was used already. */
  invalid_nonce: "This sign-in took too long or was already used. Try again.",
  unverified_email: "Google hasn't confirmed that email address, so it can't be used to sign in.",
  /** An account has the address, and Google doesn't vouch for it (isGoogleAuthoritative). */
  account_exists: "An account with this email already exists. Sign in with your email or username and password.",
  signup_disabled: "No account uses that Google address, and sign-up is closed on this AI Multi.",
} as const;

export type MobileGoogleError = keyof typeof MOBILE_GOOGLE_ERRORS;
