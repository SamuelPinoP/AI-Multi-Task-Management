import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  getCurrentUser,
  getSafeRedirectPath,
  isGuestLoginEnabled,
  isPublicSignupEnabled,
  normalizeAuthEmail,
} from "@/lib/auth";
import { LOGIN_IDENTIFIER_COOKIE, LOGIN_IDENTIFIER_MAX_LENGTH } from "@/lib/auth-constants";
import { authPageHref, loginReasonMessage } from "@/lib/auth-links";
import { cn } from "@/lib/cn";
import { isGoogleSignInEnabled } from "@/lib/google-auth";
import { googleSignInErrorMessage } from "@/lib/google-auth-core";
import { loginFailureMessage } from "@/lib/login-core";
import { GoogleSignIn } from "@/components/google-sign-in-button";
import { AgreementNotice } from "@/components/legal";
import { SignedInAsOtherAccount } from "@/components/signed-in-as-other-account";
import { uiCardClass, uiPrimaryButtonClass } from "@/components/ui";

function getErrorMessage(error: string | undefined, signupEnabled: boolean, retry: string | undefined) {
  // A wrong password, a missing field or too many attempts: the same words as the log-in pop-up (#543).
  const failure = loginFailureMessage(error, retry);
  if (failure) return failure;
  if (error === "logged-out") return "You have been logged out.";
  if (error === "reset") return "Password reset. Please sign in with your new password.";
  if (error === "guest-disabled") {
    return signupEnabled
      ? "Guest access is disabled. Create an account or sign in instead."
      : "Guest access is disabled for this deployment.";
  }
  return googleSignInErrorMessage(error);
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; email?: string; next?: string; retry?: string }>;
}) {
  const { error, email: emailParam, next, retry } = await searchParams;
  const nextPath = getSafeRedirectPath(next);
  // Filled in from links that know the address, such as invitation emails.
  const email = emailParam ? normalizeAuthEmail(emailParam) : "";

  // A guest may log in from inside the guest workspace (#458); anyone else signed in goes on.
  const currentUser = await getCurrentUser();
  if (currentUser && !currentUser.isGuest) {
    if (!email || email === normalizeAuthEmail(currentUser.email)) redirect(nextPath);
    return (
      <SignedInAsOtherAccount
        currentUser={currentUser}
        email={email}
        switchHref={authPageHref("login", { error: "logged-out", email, next: nextPath })}
        stayHref={nextPath}
      />
    );
  }

  const signupHref = authPageHref("signup", { email, next: nextPath });
  // After a failed attempt, what was typed comes back (see /api/auth/login).
  const identifier = email || (await cookies()).get(LOGIN_IDENTIFIER_COOKIE)?.value || "";
  const guestLoginEnabled = isGuestLoginEnabled();
  const signupEnabled = isPublicSignupEnabled();
  // Why the page opened, when a link or an ended session brought the visitor here (#618): nothing they did wrong.
  const reasonMessage = loginReasonMessage(error);
  const errorMessage = reasonMessage ?? getErrorMessage(error, signupEnabled, retry);
  const isSuccessMessage = error === "logged-out" || error === "reset";

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 items-center px-4 py-12">
      <section className="grid w-full gap-6 lg:grid-cols-[1.1fr_0.9fr]">
        <div className={`${uiCardClass} p-6`}>
          <div className="space-y-2">
            <p className="text-sm font-medium text-zinc-500 dark:text-zinc-400">
              Welcome back
            </p>
            <h1 className="text-2xl font-semibold">Log in to your workspace</h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Use your AI Multi account to continue to notes,
              tasks, projects, chat, and planning views.
            </p>
          </div>

          {errorMessage ? (
            <p
              className={cn(
                "mt-4 rounded-xl px-3 py-2 text-sm ring-1",
                reasonMessage
                  ? "bg-sunken text-ink ring-line"
                  : isSuccessMessage
                    ? "bg-success-soft text-success ring-success/25"
                    : "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
              )}
            >
              {errorMessage}
            </p>
          ) : null}

          {isGoogleSignInEnabled() ? <GoogleSignIn next={nextPath} className="mt-6" /> : null}

          {/* Marked up the way password managers look for a login (#351): "username" names the
              account whether an email or a username is typed, so a saved login fills both fields. */}
          <form
            action="/api/auth/login"
            method="post"
            className="mt-6 space-y-4"
          >
            <input type="hidden" name="next" value={nextPath} />
            <div>
              <label htmlFor="login" className="text-sm font-medium">
                Email or username
              </label>
              <input
                id="login"
                name="login"
                type="text"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={LOGIN_IDENTIFIER_MAX_LENGTH}
                defaultValue={identifier}
                required
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none transition focus:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:focus:border-zinc-600"
              />
            </div>
            <div>
              <label htmlFor="password" className="text-sm font-medium">
                Password
              </label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none transition focus:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:focus:border-zinc-600"
              />
            </div>
            <div className="flex justify-end">
              <Link href="/forgot-password" className="text-sm font-medium text-zinc-950 underline underline-offset-4 dark:text-zinc-50">
                Forgot password?
              </Link>
            </div>
            <button
              type="submit"
              className={`${uiPrimaryButtonClass} w-full justify-center`}
            >
              Log in
            </button>
          </form>

          <p className="mt-5 text-center text-sm text-zinc-600 dark:text-zinc-400">
            {signupEnabled ? (
              <>
                New here?{" "}
                <Link
                  href={signupHref}
                  className="font-medium text-zinc-950 underline underline-offset-4 dark:text-zinc-50"
                >
                  Create an account
                </Link>
              </>
            ) : (
              "Public signup is restricted on this deployment. Use a provided account to log in."
            )}
          </p>
          {/* Continuing with Google can create an account from here too (#356). */}
          <AgreementNotice className="mt-4 text-center">By continuing,</AgreementNotice>
        </div>

        {guestLoginEnabled ? (
          <aside className="rounded-2xl border border-zinc-200 bg-gradient-to-br from-zinc-950 to-zinc-800 p-6 text-white shadow-sm dark:border-zinc-800 dark:from-zinc-900 dark:to-zinc-950">
            <div className="flex h-full flex-col justify-between gap-8">
              <div className="space-y-3">
                <span className="inline-flex rounded-full bg-white/10 px-3 py-1 text-xs font-medium ring-1 ring-white/15">
                  No signup needed
                </span>
                <h2 className="text-3xl font-semibold tracking-tight">
                  Start planning in a guest workspace.
                </h2>
                <p className="text-sm leading-6 text-zinc-300">
                  Continue as a guest to create notes, tasks, projects, calendar
                  events, discussions, and assignments right away. Your data is
                  saved in the database and scoped to your guest session cookie.
                </p>
              </div>

              <form
                action="/api/auth/guest"
                method="post"
                className="space-y-3"
              >
                <input type="hidden" name="next" value={nextPath} />
                <button
                  type="submit"
                  className="inline-flex w-full items-center justify-center rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:-translate-y-0.5 hover:bg-zinc-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  Continue as Guest
                </button>
                <p className="text-xs text-zinc-500">
                  Guest access persists until the session expires or you log
                  out. You can still create a full account anytime.
                </p>
              </form>
            </div>
          </aside>
        ) : signupEnabled ? (
          <aside className="rounded-2xl border border-accent/30 bg-accent-soft p-6 text-ink shadow-sm">
            <div className="flex h-full flex-col justify-between gap-8">
              <div className="space-y-3">
                <span className="inline-flex rounded-full bg-surface px-3 py-1 text-xs font-semibold text-accent ring-1 ring-accent/30">
                  Signup available
                </span>
                <h2 className="text-3xl font-semibold tracking-tight">
                  Create an account to review the app.
                </h2>
                <p className="text-sm leading-6">
                  Guest access is disabled, but public signup is open. Create an
                  account to use your own login, or sign in if you already have
                  credentials.
                </p>
              </div>
              <Link
                href={signupHref}
                className="inline-flex w-full items-center justify-center rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink transition hover:-translate-y-0.5 hover:bg-accent-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Create an account
              </Link>
            </div>
          </aside>
        ) : (
          <aside className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-900 shadow-sm dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-100">
            <div className="space-y-3">
              <span className="inline-flex rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200 dark:bg-amber-900/40 dark:text-amber-100 dark:ring-amber-800">
                Restricted access
              </span>
              <h2 className="text-3xl font-semibold tracking-tight">
                Guest access is disabled.
              </h2>
              <p className="text-sm leading-6">
                This deployment is configured for known accounts only. If you
                are reviewing the demo, use the credentials provided by the
                workspace owner.
              </p>
            </div>
          </aside>
        )}
      </section>
    </main>
  );
}
