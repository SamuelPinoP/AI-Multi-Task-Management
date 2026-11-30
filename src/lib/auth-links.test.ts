import assert from "node:assert/strict";
import test from "node:test";
import { authPageHref, confirmEmailHref, invitationHref, loginReasonHref, loginReasonMessage, pageAfterLogout } from "./auth-links";

test("links to the bare page when there is nothing to keep", () => {
  assert.equal(authPageHref("login"), "/login");
  assert.equal(authPageHref("signup", { email: "", next: "/" }), "/signup");
});

test("keeps the email and the page to return to", () => {
  assert.equal(authPageHref("login", { email: "sam@example.com", next: "/projects" }), "/login?email=sam%40example.com&next=%2Fprojects");
  assert.equal(authPageHref("signup", { next: "/tasks?view=board" }), "/signup?next=%2Ftasks%3Fview%3Dboard");
});

test("puts the error first, so the page reads it like before", () => {
  assert.equal(authPageHref("login", { error: "created", email: "a+b@example.com" }), "/login?error=created&email=a%2Bb%40example.com");
  assert.equal(authPageHref("login", { error: "rate-limited", retry: 60, next: "/notes" }), "/login?error=rate-limited&retry=60&next=%2Fnotes");
});

test("sends existing accounts to log in and new addresses to sign up, then to the invitations", () => {
  assert.equal(invitationHref("sam@example.com", true), "/login?email=sam%40example.com&next=%2Fprojects");
  assert.equal(invitationHref("new@example.com", false), "/signup?email=new%40example.com&next=%2Fprojects");
});

test("a link opened signed out, or a session that ended, brings its reason and keeps the page (#618)", () => {
  assert.equal(loginReasonHref("login-required", "/tasks"), "/login?error=login-required&next=%2Ftasks");
  assert.equal(loginReasonHref("session-ended", "/events?view=agenda"), "/login?error=session-ended&next=%2Fevents%3Fview%3Dagenda");
  // Home is where logging in goes anyway.
  assert.equal(loginReasonHref("session-ended", "/"), "/login?error=session-ended");
});

test("the log-in page says why it opened, in the same words whatever the page (#618)", () => {
  const lineFor = (href: string) => loginReasonMessage(new URL(href, "http://local.invalid").searchParams.get("error") ?? undefined);
  assert.equal(lineFor(loginReasonHref("login-required", "/t/142")), "Log in to open this page.");
  // A page that doesn't exist reads the same: the line gives nothing away.
  assert.equal(lineFor(loginReasonHref("login-required", "/t/999999")), "Log in to open this page.");
  assert.equal(lineFor(loginReasonHref("session-ended", "/today")), "Your session ended. Log in again to continue.");
  // The page's other messages are its own, and a plain visit shows none.
  for (const error of [undefined, "", "logged-out", "reset", "invalid", "google-cancelled"]) assert.equal(loginReasonMessage(error), null);
});

test("logging out lands in a guest workspace on Home, or with guest workspaces off on the log-in page", () => {
  assert.equal(pageAfterLogout("/", true), "/");
  assert.equal(pageAfterLogout("/", false), "/login?error=logged-out");
});

test("logging out goes where Switch accounts asks, guest workspaces on or off", () => {
  const switchAccounts = authPageHref("login", { error: "logged-out", email: "sam@example.com", next: "/projects" });
  assert.equal(pageAfterLogout(switchAccounts, true), switchAccounts);
  assert.equal(pageAfterLogout(switchAccounts, false), switchAccounts);
});

test("the Check your email page keeps where to continue, and says how a link went (#350)", () => {
  assert.equal(confirmEmailHref(), "/verify-email");
  assert.equal(confirmEmailHref({ next: "/" }), "/verify-email");
  assert.equal(confirmEmailHref({ next: "/projects" }), "/verify-email?next=%2Fprojects");
  assert.equal(confirmEmailHref({ status: "confirmed" }), "/verify-email?status=confirmed");
  assert.equal(confirmEmailHref({ status: "invalid", next: "/tasks?view=board" }), "/verify-email?status=invalid&next=%2Ftasks%3Fview%3Dboard");
});

test("round-trips through the URL parser", () => {
  const url = new URL(invitationHref("o'neil+test@example.com", true), "http://local.invalid");
  assert.equal(url.searchParams.get("email"), "o'neil+test@example.com");
  assert.equal(url.searchParams.get("next"), "/projects");
});
