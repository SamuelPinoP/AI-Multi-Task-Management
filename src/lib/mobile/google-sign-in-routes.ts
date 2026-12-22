import "server-only";

import { accountForGoogleIdentity } from "@/lib/google-auth";
import { createGoogleKeys, verifyGoogleIdToken, type GoogleKeys } from "@/lib/google-id-token";
import { prismaOAuthStore } from "@/lib/mcp/oauth-store";
import { createMobileGoogleSignIn, prismaNonceStore } from "@/lib/mobile/google-sign-in";
import { mobileGoogleSignIn } from "@/lib/mobile/google-sign-in-core";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit } from "@/lib/rate-limit";

// The Android app's Google sign-in (#725) with the real database, rate limits and Google's keys. One
// per server, so Google's keys stay cached between requests for as long as Google allows.

const keysByUrl = new Map<string, GoogleKeys>();

function googleKeys() {
  // Google's own address, or the tests' stand-in (GOOGLE_OAUTH_URL); the endpoints answer 404 before this without either.
  const url = mobileGoogleSignIn(process.env)?.certsUrl;
  if (!url) throw new Error("Google sign-in for the Android app is off.");
  let keys = keysByUrl.get(url);
  if (!keys) keysByUrl.set(url, (keys = createGoogleKeys({ url })));
  return keys;
}

export const mobileGoogleSignInServer = createMobileGoogleSignIn({
  env: process.env,
  store: prismaOAuthStore(prisma),
  nonces: prismaNonceStore(prisma),
  verifyIdToken: (idToken) => verifyGoogleIdToken(idToken, googleKeys()),
  // A new account counts in the admins’ weekly sign-up summary (#699), as one made on the web does.
  accountFor: (identity, { ip }) => accountForGoogleIdentity(identity, ip),
  rateLimit: consumeRateLimit,
});
