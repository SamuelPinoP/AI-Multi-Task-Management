// Sign-in's tables kept in memory (#477), doing what prismaOAuthStore's queries do, for the unit tests of
// sign-in's endpoints (oauth-server.test.ts) and the Android app's Google sign-in (#725).
import { mayConnectApps, type AccountCheck, type NewAuthorizationCode, type NewRefreshToken, type OAuthStore, type RegisteredClient } from "./oauth-store";

export type Grant = { id: string; userId: string; clientId: string; clientName: string; clientAddress: string; scopes: string[]; revokedAt: Date | null };

/** The tables, kept in memory, doing what prismaOAuthStore's queries do. */
export function memoryStore(accounts: Map<string, AccountCheck>) {
  const clients = new Map<string, RegisteredClient>();
  const codes = new Map<string, NewAuthorizationCode & { usedAt: Date | null; grantId: string | null }>();
  const grants = new Map<string, Grant>();
  const refreshTokens = new Map<string, NewRefreshToken & { grantId: string; createdAt: Date }>();
  const allowed = (userId: string) => mayConnectApps(accounts.get(userId)!);
  const revoke = (grantId: string, now: Date) => {
    const grant = grants.get(grantId);
    if (grant && !grant.revokedAt) grant.revokedAt = now;
  };

  const store: OAuthStore = {
    findClient: async (id) => clients.get(id) ?? null,
    createClient: async (client) => void clients.set(client.id, client),
    createCode: async (code) => void codes.set(code.codeHash, { ...code, usedAt: null, grantId: null }),
    async findCode(codeHash) {
      const code = codes.get(codeHash);
      return code ? { ...code, accountAllowed: allowed(code.userId) } : null;
    },
    async claimCode(codeHash, now) {
      const code = codes.get(codeHash);
      if (!code || code.usedAt) return false;
      code.usedAt = now;
      return true;
    },
    async connect({ codeHash, userId, clientId, clientName, clientAddress, scopes, refreshToken, now }) {
      let grant = [...grants.values()].find((row) => row.userId === userId && row.clientId === clientId && !row.revokedAt);
      if (grant) Object.assign(grant, { clientName, clientAddress, scopes: [...new Set([...grant.scopes, ...scopes])] });
      else {
        grant = { id: `grant-${grants.size + 1}`, userId, clientId, clientName, clientAddress, scopes, revokedAt: null };
        grants.set(grant.id, grant);
      }
      refreshTokens.set(refreshToken.id, { ...refreshToken, grantId: grant.id, createdAt: now });
      if (codeHash) codes.get(codeHash)!.grantId = grant.id;
      return { grantId: grant.id };
    },
    async findRefreshToken(id) {
      const token = refreshTokens.get(id);
      if (!token) return null;
      const grant = grants.get(token.grantId)!;
      return { ...token, grant: { userId: grant.userId, clientId: grant.clientId, revoked: Boolean(grant.revokedAt), accountAllowed: allowed(grant.userId) } };
    },
    async rotateRefreshToken({ id, oldHash, newHash, expiresAt }) {
      const token = refreshTokens.get(id);
      if (!token || token.tokenHash !== oldHash) return false;
      Object.assign(token, { tokenHash: newHash, expiresAt });
      return true;
    },
    async disconnectDevice({ refreshTokenId, grantId, now }) {
      refreshTokens.delete(refreshTokenId);
      if (![...refreshTokens.values()].some((token) => token.grantId === grantId && token.expiresAt > now)) revoke(grantId, now);
    },
    async revokeGrant(grantId, now) {
      revoke(grantId, now);
      for (const [id, token] of refreshTokens) if (token.grantId === grantId) refreshTokens.delete(id);
    },
  };
  return { store, clients, codes, grants, refreshTokens };
}
