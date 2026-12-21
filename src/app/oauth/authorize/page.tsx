import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ConsentCard, ConsentProblem, GuestConsentCard } from "@/components/oauth/consent-card";
import { getSessionUser, requirePageUser } from "@/lib/auth";
import { authPageHref } from "@/lib/auth-links";
import { isGoogleSignInEnabled } from "@/lib/google-auth";
import { appTile, knownApp } from "@/lib/mcp/connect";
import { isSignInEnabled, signInOrigin } from "@/lib/mcp/oauth";
import { asksToCreateAccount, OAUTH_PATHS } from "@/lib/mcp/oauth-paths";
import { oauthServer } from "@/lib/mcp/oauth-routes";
import { MOBILE_APP_TILE } from "@/lib/mobile/app";
import { clientIpFrom } from "@/lib/rate-limit-core";

export const metadata: Metadata = {
  title: "Connect an app · AI Multi",
  robots: { index: false, follow: false },
};

type SearchParams = Record<string, string | string[] | undefined>;

/** The link's parameters as the app sent them, repeats included, so a repeated one is refused. */
function toSearchParams(values: SearchParams) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(name, item);
  }
  return params;
}

/**
 * Where an AI app sends the person to connect (#477, design 3C): the OAuth 2.1 authorization
 * endpoint. Signed-out visitors log in first and come back (src/proxy.ts), and an unconfirmed email
 * is confirmed first (requirePageUser). A link that's wrong about the app itself shows why; any
 * other mistake goes back to the app as an OAuth error. The Android app (#687) connects here too,
 * described in its own words. Off unless MCP_ENABLED or MOBILE_APP_ENABLED is "true", and an app
 * whose own switch is off is told so. A link with prompt=create (the app's Create account, #725)
 * sends someone signed out to sign-up instead of log-in.
 */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  if (!isSignInEnabled(process.env)) notFound();
  const params = toSearchParams(await searchParams);
  // src/proxy.ts sends a browser without a session cookie; this is one whose session has ended.
  if (asksToCreateAccount(params) && !(await getSessionUser())) redirect(authPageHref("signup", { next: `${OAUTH_PATHS.authorize}?${params}` }));
  const user = await requirePageUser();
  const requestHeaders = await headers();
  const consent = await oauthServer.prepareConsent(params, {
    origin: signInOrigin(process.env, requestHeaders),
    ip: clientIpFrom(requestHeaders),
  });
  if (consent.kind === "redirect") redirect(consent.location);
  if (consent.kind === "fatal") return <ConsentProblem message={consent.message} />;

  const app = { ...consent.app, tile: consent.app.mobile ? MOBILE_APP_TILE : (knownApp(consent.app)?.tile ?? appTile(consent.app.name)) };
  // Who the page was made for, so Allow from a copy left open after switching accounts in another tab acts for nobody (#611).
  const fields: Array<[string, string]> = [...[...params.entries()].filter(([name]) => name !== "pageUser"), ["pageUser", user.id]];
  if (user.isGuest) {
    return <GuestConsentCard app={app} fields={fields} next={`${OAUTH_PATHS.authorize}?${params}`} googleSignIn={isGoogleSignInEnabled()} />;
  }
  return <ConsentCard app={app} signedInAs={user.name?.trim() || user.email} wantsWrite={consent.request.scopes.includes("write")} fields={fields} />;
}
