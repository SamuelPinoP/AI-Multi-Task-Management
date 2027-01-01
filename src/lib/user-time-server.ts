import "server-only";
import { cookies } from "next/headers";
import { appCaller } from "@/lib/mobile/app-caller";
import { TIME_ZONE_COOKIE, timeZoneFromCookie, toWallClock } from "@/lib/user-time";

/**
 * The browser's time zone from the `tz` cookie, or null when it isn't set or valid. The Android app sends no cookie (#786):
 * its person's is the one saved with their account, from the browser they used last.
 */
export async function getUserTimeZone() {
  const caller = appCaller();
  if (caller) return caller.timeZone;
  const cookieStore = await cookies();
  return timeZoneFromCookie(cookieStore.get(TIME_ZONE_COOKIE)?.value);
}

/** Now, as the signed-in user's wall clock; see `@/lib/user-time`. */
export async function getUserNow() {
  return toWallClock(await getUserTimeZone());
}
