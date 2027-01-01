// Which requests to the website's API come from the Android app (#786). openToApp (website-api.ts) checks the app's token
// and runs the route for the person it speaks for, so nothing in between has to pass them on: requireApiUser() answers with
// them, and what a route reads from a browser's cookies, such as the time zone, comes from their connection instead.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ApiUser, AuthUser } from "@/lib/auth";
import { PAGE_USER_HEADER } from "@/lib/auth-constants";
import type { MobileCaller } from "@/lib/mobile/access";
import { actsForAnotherUser } from "@/lib/session-watch-core";

type RequestHeaders = Pick<Headers, "get">;

const callers = new AsyncLocalStorage<MobileCaller>();

/** Runs a route for the person whose phone sent the request, and what it leaves for after the response too. */
export function asAppCaller<Result>(caller: MobileCaller, run: () => Result): Result {
  return callers.run(caller, run);
}

/** The person whose phone sent the request that's being answered, or null when a browser did. */
export function appCaller() {
  return callers.getStore() ?? null;
}

/** Whether a request brings a token, usable or not: the Android app's and AI apps' do, a browser's never does. */
export function bringsToken(headers: RequestHeaders) {
  return /^bearer(?:\s|$)/i.test(headers.get("authorization") ?? "");
}

/**
 * Who a request to the website's API acts for, for requireApiUser(): the person whose phone sent it, on a route that's open
 * to the app, or `browserUser`, whoever the cookie belongs to. A request with a token is never the cookie's, whatever is
 * wrong with the token: on a route that's closed to the app it's nobody's.
 */
export async function apiUser(headers: RequestHeaders, browserUser: () => Promise<AuthUser | null>): Promise<ApiUser | null> {
  const caller = appCaller();
  if (caller) return { ...caller.actor, isGuest: false, emailVerifiedAt: caller.emailVerifiedAt };
  if (bringsToken(headers)) return null;
  const user = await browserUser();
  return user && !actsForAnotherUser(headers.get(PAGE_USER_HEADER), user.id) ? user : null;
}
