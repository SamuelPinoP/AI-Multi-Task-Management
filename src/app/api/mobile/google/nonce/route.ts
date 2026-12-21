import { mobileGoogleSignInServer } from "@/lib/mobile/google-sign-in-routes";

// A nonce for one Google sign-in from the Android app (#725), which Google writes into the ID token
// and signing in uses up. 404 while the app's Google sign-in is off; see src/lib/mobile/google-sign-in.ts.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return mobileGoogleSignInServer.nonce(request);
}
