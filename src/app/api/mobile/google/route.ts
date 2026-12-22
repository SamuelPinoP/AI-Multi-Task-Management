import { mobileGoogleSignInServer } from "@/lib/mobile/google-sign-in-routes";

// The Android app signs in with Google in one tap (#725): it sends the ID token Android's account
// sheet gave it and gets the same tokens as sign-in on the consent page. 404 unless MOBILE_APP_ENABLED,
// Google sign-in and GOOGLE_ANDROID_CLIENT_IDS are all set; see src/lib/mobile/google-sign-in.ts.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return mobileGoogleSignInServer.signIn(request);
}
