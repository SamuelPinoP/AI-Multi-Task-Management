// Kept free of server-only imports so it can be unit tested with plain Node.

/** Where invitees answer their project invitations. */
export const INVITATIONS_PATH = "/projects";

type AuthPageParams = {
  error?: string;
  retry?: number;
  /** Filled in on the form. */
  email?: string;
  /** Where to go after logging in. "/" is the default, so it's left out. */
  next?: string;
};

/**
 * Links to the log in and sign up pages. Switching between them, or landing on
 * one after an error, keeps the email address and the page to return to.
 */
export function authPageHref(page: "login" | "signup", { error, retry, email, next }: AuthPageParams = {}) {
  const params = new URLSearchParams();
  if (error) params.set("error", error);
  if (retry !== undefined) params.set("retry", String(retry));
  if (email) params.set("email", email);
  if (next && next !== "/") params.set("next", next);
  const query = params.toString();
  return query ? `/${page}?${query}` : `/${page}`;
}

/**
 * Why the log-in page opened without the visitor asking (#618): a link to a page inside the app,
 * opened with no session cookie (src/proxy.ts), or a session that ended while the app was open
 * (unused for 30 days, or logged out from another device). Logging in comes back to `next`.
 */
export type LoginReason = "login-required" | "session-ended";

export function loginReasonHref(reason: LoginReason, next: string) {
  return authPageHref("login", { error: reason, next });
}

/** The log-in page's line for a reason above, or null for any other `error`. The same whether or not the page exists. */
export function loginReasonMessage(error: string | undefined) {
  if (error === "login-required") return "Log in to open this page.";
  if (error === "session-ended") return "Your session ended. Log in again to continue.";
  return null;
}

/**
 * Where logging out lands, given the page the form asked for (already checked, "/" when none).
 * "Switch accounts?" asks to reopen the log-in page for the invited address. Otherwise it's Home,
 * which puts every signed-out visitor in a new guest workspace (#544), never on a log-in form they
 * didn't ask for. With guest workspaces off, Home would send a browser that has signed in to the
 * log-in page anyway, so it goes there directly and says the log-out worked.
 */
export function pageAfterLogout(next: string, guestsEnabled: boolean) {
  if (next !== "/") return next;
  return guestsEnabled ? "/" : authPageHref("login", { error: "logged-out" });
}

/** The page that waits for the email to be confirmed (#350); `next` is where it continues after. */
export const CONFIRM_EMAIL_PATH = "/verify-email";

/**
 * Links to the "Check your email" page. `status` says how a confirmation link
 * went, for a browser that isn't signed in to that account.
 */
export function confirmEmailHref({ next, status }: { next?: string; status?: "confirmed" | "invalid" } = {}) {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (next && next !== "/") params.set("next", next);
  const query = params.toString();
  return query ? `${CONFIRM_EMAIL_PATH}?${query}` : CONFIRM_EMAIL_PATH;
}

/**
 * Where a project invitation email points: log in when the address already has
 * an account, sign up when it doesn't, then on to the invitations either way.
 */
export function invitationHref(email: string, hasAccount: boolean) {
  return authPageHref(hasAccount ? "login" : "signup", { email, next: INVITATIONS_PATH });
}
