// Who a request to the website's API acts for (#786), as requireApiUser() answers: the person whose phone sent it, the
// cookie's, or nobody.
import assert from "node:assert/strict";
import test from "node:test";
import type { AuthUser } from "../auth";
import { PAGE_USER_HEADER } from "../auth-constants";
import type { MobileCaller } from "./access";
import { apiUser, appCaller, asAppCaller, bringsToken } from "./app-caller";

const COOKIE_USER: AuthUser = { id: "browser-person", name: "Ben", email: "ben@example.com", isGuest: false, emailVerifiedAt: new Date("2026-10-01") };
const CALLER: MobileCaller = {
  userId: "phone-person",
  grantId: "grant-1",
  clientId: "aim_ci_phone",
  scopes: ["read", "write"],
  timeZone: "Europe/Madrid",
  emailVerifiedAt: new Date("2026-11-01"),
  actor: { id: "phone-person", name: "Ana", email: "ana@example.com", via: "AI Multi for Android" },
};

/** Who the request acts for in a browser where `user` is signed in, and how often the session was read for it. */
async function actsFor(headers: Record<string, string>, user: AuthUser | null = COOKIE_USER) {
  let reads = 0;
  const found = await apiUser(new Headers(headers), async () => {
    reads += 1;
    return user;
  });
  return { user: found, reads };
}

test("a browser's request acts for whoever is signed in there", async () => {
  assert.deepEqual(await actsFor({}), { user: COOKIE_USER, reads: 1 });
  assert.deepEqual(await actsFor({}, null), { user: null, reads: 1 });
  // A page made for someone else counts as signed out (#611).
  assert.equal((await actsFor({ [PAGE_USER_HEADER]: "someone-else" })).user, null);
  assert.equal((await actsFor({ [PAGE_USER_HEADER]: COOKIE_USER.id })).user, COOKIE_USER);
});

test("one from the app acts for the person whose phone it is, and says so in what it records", async () => {
  const headers = { authorization: "Bearer aim_at_x.y" };
  const { user, reads } = await asAppCaller(CALLER, () => actsFor(headers));
  assert.deepEqual(user, { id: "phone-person", name: "Ana", email: "ana@example.com", via: "AI Multi for Android", isGuest: false, emailVerifiedAt: CALLER.emailVerifiedAt });
  assert.equal(reads, 0, "whatever cookie comes with it");
});

test("a token that nothing checked is nobody's, on a route that's closed to the app: never the cookie's", async () => {
  for (const authorization of ["Bearer aim_at_x.y", "bearer aim_at_x.y", "BEARER x", "Bearer", "Bearer ", "Bearer  two words"]) {
    assert.deepEqual(await actsFor({ authorization }), { user: null, reads: 0 }, authorization);
  }
});

test("only a bearer token is one: anything else leaves the request to the cookie", () => {
  for (const authorization of ["Basic YTpi", "Bearerx", "Token Bearer x", "aim_at_x.y", ""]) {
    assert.equal(bringsToken(new Headers({ authorization })), false, authorization);
  }
  assert.equal(bringsToken(new Headers()), false);
});

test("the caller is there for everything a route does, and for no other request", async () => {
  const other: MobileCaller = { ...CALLER, userId: "someone-else" };
  const seen = await Promise.all([
    asAppCaller(CALLER, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return appCaller()?.userId;
    }),
    asAppCaller(other, async () => appCaller()?.userId),
    (async () => appCaller())(),
  ]);
  assert.deepEqual(seen, ["phone-person", "someone-else", null]);
  assert.equal(appCaller(), null);
});
