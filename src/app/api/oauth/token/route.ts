import { oauthServer } from "@/lib/mcp/oauth-routes";
import { preflight } from "@/lib/mcp/oauth-server";

// AI apps and the Android app (#687) trade a consent code, or a refresh token, for an access token
// here (#477). Each answers 404 while its own switch, MCP_ENABLED or MOBILE_APP_ENABLED, is off; see
// src/lib/mcp/oauth-server.ts.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return oauthServer.token(request);
}

export function OPTIONS() {
  return preflight();
}
