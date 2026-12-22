import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { mintAccessToken } from "../../src/lib/mcp/access-token";
import { MOBILE_APP_IDS, MOBILE_APP_NAME } from "../../src/lib/mobile/app";
import { queryDatabase, sessionUserId } from "./helpers";

// A phone connected to an account, for the Android app's API (#688, #715): a token the test mints and a grant put
// in by hand, as sign-in stores them. oauth.spec.ts connects the way the app does.

/** The e2e server's signing secret (scripts/run-playwright-e2e.mjs, playwright.config.ts). A test value. */
const MCP_TOKEN_SECRET = "e2e-mcp-token-secret-not-a-real-secret";

export type Phone = { userId: string; token: string; request: APIRequestContext };

/** The server's own address, which a token names: the one in its 401 challenge for AI apps. */
export async function serverOrigin(request: APIRequestContext) {
  const response = await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/list" }, maxRedirects: 0 });
  const metadata = /resource_metadata="([^"]+)"/.exec(response.headers()["www-authenticate"] ?? "")?.[1];
  expect(metadata, "the challenge names the server").toBeTruthy();
  return new URL(metadata!).origin;
}

/** A token for the account's grant, bound to `resource`: the app's API, or another endpoint for a test that it's refused. */
export function phoneToken({ userId, grantId, clientId, scopes, resource }: { userId: string; grantId: string; clientId: string; scopes: string[]; resource: string }) {
  return mintAccessToken({ userId, grantId, clientId, scopes, resource }, { secret: MCP_TOKEN_SECRET });
}

/** A phone connected to the account signed in on `page`, as Allow on the consent page leaves it. */
export async function connectPhone(page: Page, request: APIRequestContext, scopes = ["read", "write"]): Promise<Phone & { grantId: string; clientId: string }> {
  const userId = await sessionUserId(page.context());
  // One grant per app and account: each phone here is an app of its own.
  const grantId = `e2e-phone-${randomUUID().slice(0, 8)}`;
  const clientId = `e2e-phone-client-${randomUUID().slice(0, 8)}`;
  await queryDatabase(
    `INSERT INTO "McpGrant" (id, "userId", "clientId", "clientName", "clientAddress", scopes, "createdAt") VALUES ($1, $2, $3, $4, $5, $6::text[], (now() AT TIME ZONE 'utc'))`,
    [grantId, userId, clientId, MOBILE_APP_NAME, MOBILE_APP_IDS[0], scopes],
  );
  const resource = `${await serverOrigin(request)}/api/mobile`;
  return { userId, grantId, clientId, request, token: phoneToken({ userId, grantId, clientId, scopes, resource }) };
}
