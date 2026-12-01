"use server";

import { headers } from "next/headers";
import { createGuestUser, createSession, getSessionUser, isGuestLoginEnabled } from "@/lib/auth";
import { seedGuestSample } from "@/lib/guest-sample";
import { isTimeZone } from "@/lib/guest-sample-core";
import { guestStartRefusal, type GuestStartResult } from "@/lib/guest-start-core";
import { consumeRateLimit } from "@/lib/rate-limit";
import { clientIpFrom, RATE_LIMITS } from "@/lib/rate-limit-core";

/**
 * Starts a guest workspace, with sample content, for a new visitor on `/` (#460). The start page calls it
 * from the browser, so the uptime check and link previews, which don't run scripts, never make one and never
 * wake the database. As a server action it runs in the start page's own function, which has just served the
 * page, where an API route ran in another function that usually had to start cold for it (#628). Setting the
 * session cookie makes Next draw `/` again in the same response, so Home comes back with the answer.
 */
export async function startGuestWorkspace(timeZone: unknown): Promise<GuestStartResult> {
  const requestHeaders = await headers();
  const refusal = guestStartRefusal(isGuestLoginEnabled(), requestHeaders);
  if (refusal) return { error: refusal };
  // Signed in meanwhile, say in another tab: that session stays.
  if (await getSessionUser()) return { error: "signed-in" };

  const limit = await consumeRateLimit(RATE_LIMITS.guestIp, clientIpFrom(requestHeaders));
  if (!limit.allowed) return { error: "rate-limited", retryAfterSeconds: limit.retryAfterSeconds };

  const user = await createGuestUser();
  // The sample's dates fall around today in the browser's zone.
  await seedGuestSample(user.id, isTimeZone(timeZone) ? timeZone : "UTC");
  await createSession(user.id, { method: "GUEST", newAccount: true });
  return { started: true };
}
