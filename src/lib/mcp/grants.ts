// Whether an app's grant (#477) still stands, for every request of an access token that reads or
// changes something: the MCP tools (tools.ts) and the Android app's API (src/lib/mobile/access.ts).
// Checking the token itself needs no database; this does, so an app disconnected on Connected apps
// stops at once, though its token lasts an hour. No MCP SDK here, so the app's API doesn't load it.
import type { PrismaClient } from "@prisma/client";
import { isLastActiveStale, lastActiveStaleBefore } from "@/lib/sign-in-history-core";
import { isValidTimeZone } from "@/lib/user-time";
import type { WriteActor } from "@/lib/writes";

export type GrantCheckDb = Pick<PrismaClient, "mcpGrant">;

/** Who a verified access token speaks for, and what it carries. */
export type GrantCaller = { userId: string; grantId: string; scopes: string[] };

/**
 * Whether the token's grant still stands, and if it does, the person's time zone, when they
 * confirmed their email, and who changes are made as: the person, via the app's name as they
 * approved it. A disconnected app, another person's grant, a scope the grant lacks, a guest, or an
 * account whose email isn't confirmed all get null. Marks the grant used, at most once an hour,
 * while the database is awake.
 */
export async function checkGrant(db: GrantCheckDb, caller: GrantCaller, now: Date) {
  const grant = await db.mcpGrant.findUnique({
    where: { id: caller.grantId },
    select: {
      userId: true,
      clientName: true,
      scopes: true,
      revokedAt: true,
      lastUsedAt: true,
      user: { select: { isGuest: true, emailVerifiedAt: true, timeZone: true, name: true, email: true } },
    },
  });
  if (!grant || grant.revokedAt || grant.userId !== caller.userId) return null;
  // Sign-in (#477) refuses both; a grant that exists anyway gets nothing.
  if (grant.user.isGuest || !grant.user.emailVerifiedAt) return null;
  if (!caller.scopes.every((scope) => grant.scopes.includes(scope))) return null;

  if (isLastActiveStale(grant.lastUsedAt, now)) {
    await db.mcpGrant.updateMany({
      where: { id: caller.grantId, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: lastActiveStaleBefore(now) } }] },
      data: { lastUsedAt: now },
    });
  }
  const actor: WriteActor = { id: grant.userId, name: grant.user.name, email: grant.user.email, via: grant.clientName };
  return { timeZone: isValidTimeZone(grant.user.timeZone) ? grant.user.timeZone : "UTC", emailVerifiedAt: grant.user.emailVerifiedAt, actor };
}
