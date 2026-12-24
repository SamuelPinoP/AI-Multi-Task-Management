import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, SESSION_COOKIE_NAME } from "@/lib/auth-constants";
import { authPageHref, loginReasonHref } from "@/lib/auth-links";
import { asksToCreateAccount, OAUTH_PATHS } from "@/lib/mcp/oauth-paths";

// The Privacy Policy and Terms of Service must open signed out: Google's reviewers and new visitors read them (#358).
// Old /logout links only go Home (src/app/logout/route.ts), so they open signed out too, never on the log-in page.
const publicPaths = new Set(["/", "/login", "/logout", "/signup", "/forgot-password", "/reset-password", "/verify-email", "/privacy", "/terms"]);

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE_NAME)?.value);

  // The Android app's Create account (#725): its consent link asks for sign-up instead, then comes back.
  if (!hasSession && pathname === OAUTH_PATHS.authorize && asksToCreateAccount(request.nextUrl.searchParams)) {
    return NextResponse.redirect(new URL(authPageHref("signup", { next: `${pathname}${search}` }), request.url));
  }
  // A link into the app, opened signed out: the log-in page says to log in to open it, then comes back (#618).
  if (!hasSession && !publicPaths.has(pathname)) {
    return NextResponse.redirect(new URL(loginReasonHref("login-required", `${pathname}${search}`), request.url));
  }

  // Links to a task, from search, Home, the Planner and emails, are `/tasks?task=<id>`, and open its own page (#352). They
  // go straight there, so the list doesn't show for a moment on the way (#777).
  const task = pathname === "/tasks" ? request.nextUrl.searchParams.get("task") : null;
  if (task) return NextResponse.redirect(new URL(`/tasks/${encodeURIComponent(task)}`, request.url));

  // A cookie whose session has ended still gets this far. Pages then send the
  // visitor to log in and back here (requirePageUser in src/lib/auth.ts), so
  // they need the address; it replaces anything the browser sent under that name.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_PATH_HEADER, `${pathname}${search}`);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

export const config = {
  // The installable app's files must load signed out too: browsers fetch the
  // manifest, icons and service worker without following a login redirect.
  // AI apps read sign-in's metadata in /.well-known/ before anyone signs in (#477).
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|uploads|sw.js|manifest.webmanifest|icons/|\\.well-known/).*)"],
};
