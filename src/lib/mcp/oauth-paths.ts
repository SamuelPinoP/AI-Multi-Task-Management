// The addresses of sign-in for AI apps (#477), apart from oauth.ts and with no imports, because the
// consent page's client code posts to them: oauth.ts imports node:crypto, which the browser doesn't
// have, and webpack fails the whole build on a client file that reaches it (#594).

/** Where each part of sign-in lives. The consent page is a page; the rest answer apps directly. */
export const OAUTH_PATHS = {
  authorize: "/oauth/authorize",
  /** Where the consent page's Allow and Cancel post to. */
  decide: "/api/oauth/authorize",
  token: "/api/oauth/token",
  register: "/api/oauth/register",
  revoke: "/api/oauth/revoke",
  authorizationServerMetadata: "/.well-known/oauth-authorization-server",
  protectedResourceMetadata: "/.well-known/oauth-protected-resource",
} as const;

/**
 * Whether a consent link asks to create an account (prompt=create, from OpenID Connect's
 * "Initiating User Registration"): the Android app's Create account button (#725). Someone signed
 * out then goes to sign-up instead of log-in, and comes back to the consent page.
 */
export function asksToCreateAccount(params: URLSearchParams) {
  return params.getAll("prompt").some((prompt) => prompt.split(" ").includes("create"));
}
