import { oauthServer } from "@/lib/mcp/oauth-routes";
import { preflight } from "@/lib/mcp/oauth-server";

// Dynamic Client Registration (RFC 7591, #477), for AI apps without a Client ID Metadata Document
// and for the Android app (#687). Each answers 404 while its own switch, MCP_ENABLED or
// MOBILE_APP_ENABLED, is off; see src/lib/mcp/oauth-server.ts.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return oauthServer.register(request);
}

export function OPTIONS() {
  return preflight();
}
