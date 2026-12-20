import { NextResponse } from "next/server";
import {
  createGuestUser,
  createSessionRecord,
  getSafeRedirectPath,
  getSessionCookieOptions,
  isGuestLoginEnabled,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";
import { consumeRateLimit } from "@/lib/rate-limit";
import { clientIpFrom, RATE_LIMITS } from "@/lib/rate-limit-core";
import { urlOnThisSite } from "@/lib/same-site";

function redirectTo(request: Request, path: string, status = 303) {
  return NextResponse.redirect(urlOnThisSite(request, path), status);
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const nextPath = getSafeRedirectPath(String(formData.get("next") || ""));

  if (!isGuestLoginEnabled()) {
    return redirectTo(
      request,
      `/login?error=guest-disabled&next=${encodeURIComponent(nextPath)}`,
    );
  }

  const limit = await consumeRateLimit(RATE_LIMITS.guestIp, clientIpFrom(request.headers));
  if (!limit.allowed) {
    return redirectTo(
      request,
      `/login?error=rate-limited&retry=${limit.retryAfterSeconds}&next=${encodeURIComponent(nextPath)}`,
    );
  }

  const user = await createGuestUser();
  const { token, cookieExpiresAt } = await createSessionRecord(user.id, { method: "GUEST", newAccount: true });
  const response = redirectTo(request, nextPath);
  response.cookies.set(
    SESSION_COOKIE_NAME,
    token,
    getSessionCookieOptions(cookieExpiresAt),
  );

  return response;
}
