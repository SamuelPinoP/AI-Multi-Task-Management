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
