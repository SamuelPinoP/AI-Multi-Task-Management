import "server-only";

import { after } from "next/server";
import { accountForGoogleIdentity } from "@/lib/google-auth";
import { createGoogleKeys, verifyGoogleIdToken, type GoogleKeys } from "@/lib/google-id-token";
import { prismaOAuthStore } from "@/lib/mcp/oauth-store";
import { createMobileGoogleSignIn, prismaNonceStore } from "@/lib/mobile/google-sign-in";
import { mobileGoogleSignIn } from "@/lib/mobile/google-sign-in-core";
import { alertAdminsOfNewAccount } from "@/lib/new-account-alert";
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
  async accountFor(identity, { ip, origin }) {
    const account = await accountForGoogleIdentity(identity, ip);
    if ("created" in account && account.created) {
      // The owner hears about it once the response is on its way (#429), as with web sign-in.
      after(() => alertAdminsOfNewAccount({ id: account.userId, name: identity.name, username: null, email: identity.email }, "google", origin));
    }
    return account;
  },
  rateLimit: consumeRateLimit,
});
