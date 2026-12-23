import "server-only";

// Push messages to the Android app (#689), wired to the database: the address each phone sends with its sync, kept
// with its connection (PhonePush), and the "changed" messages a change sends the phones of the people it concerns.
// notifyLive (src/lib/realtime-server.ts) calls notifyPhones after the response, with the same people as its hint
// to their open tabs, so every route that tells tabs tells phones too. The rules are in push-core.ts; Firebase's API
// is fcm.ts. While FIREBASE_SERVICE_ACCOUNT is unset, nothing here runs and sync answers `push: false`.
import { Prisma, type PrismaClient } from "@prisma/client";
import { fcmSender, type PushSender } from "@/lib/mobile/fcm";
import { PHONE_PUSH_WINDOW_MS, pushSettings, readPushAddress } from "@/lib/mobile/push-core";
import { prisma } from "@/lib/prisma";

let sender: { settings: string; send: PushSender } | null = null;

/** Firebase, with the token it gives kept for the next message: one sender per instance while its settings stay. */
function firebase(): PushSender | null {
  const settings = pushSettings(process.env);
  if (!settings) return null;
  const key = JSON.stringify(settings);
  if (sender?.settings !== key) sender = { settings: key, send: fcmSender(settings) };
  return sender.send;
}

/** Whether AI Multi sends push messages: Firebase's settings are there. */
export function phonePushEnabled() {
  return pushSettings(process.env) !== null;
}

type PushDb = Pick<PrismaClient, "phonePush" | "$transaction">;

/**
 * The address a sync sent (`push`), kept with the phone's connection in place of the one before and taken from any
 * other connection, since the person may have signed in with another account. A sync without one changes nothing.
 * Answers whether the phone gets messages now, which sync tells it. Off, it keeps nothing and answers false.
 */
export async function keepPushAddress(db: PushDb, grantId: string, sent: string | null) {
  if (!phonePushEnabled()) return false;
  const address = readPushAddress(sent);
  const kept = await db.phonePush.findUnique({ where: { grantId }, select: { address: true } });
  if (!address || kept?.address === address) return Boolean(kept);
  try {
    await db.$transaction([
      db.phonePush.deleteMany({ where: { address, grantId: { not: grantId } } }),
      db.phonePush.upsert({ where: { grantId }, create: { grantId, address }, update: { address, sentAt: null, pendingSince: null } }),
    ]);
  } catch (error) {
    // Two connections sent the same address at once: the other one has it now, until this phone's next sync.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return Boolean(kept);
    throw error;
  }
  return true;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends one phone the message, and forgets its address if Firebase says it won't work again. */
async function deliver(send: PushSender, phone: { grantId: string; address: string }) {
  if ((await send(phone.address)) === "gone") await prisma.phonePush.deleteMany({ where: phone });
}

/**
 * Tells the phones of `people` that something changed, except the one that made the change (`except`, its
 * connection), which already has it. A phone not told for a window hears at once; one told less than a window ago
 * hears at the window's end, once, of every change in between: the first such change waits for it here, after the
 * response, and the rest find it waiting. The database's clock decides, and each step claims its row, so two
 * requests at once never send one phone two messages. Revoked connections get nothing. `thatKeepFiles` leaves out the
 * phones that don't keep attached files (#748), such as those with an older version of the app.
 */
export async function notifyPhones(people: readonly string[], { except, thatKeepFiles = false }: { except?: string; thatKeepFiles?: boolean } = {}) {
  const send = firebase();
  if (!send || people.length === 0) return;
  const phones = await prisma.$queryRaw<{ grantId: string }[]>`
    SELECT p."grantId" FROM "PhonePush" p JOIN "McpGrant" g ON g.id = p."grantId"
    WHERE g."userId" = ANY(${[...new Set(people)]}::text[]) AND g."revokedAt" IS NULL AND p."grantId" <> ${except ?? ""}
      ${thatKeepFiles ? Prisma.sql`AND EXISTS (SELECT 1 FROM "Device" d WHERE d."grantId" = p."grantId")` : Prisma.empty}`;
  if (phones.length === 0) return;
  const ids = phones.map((phone) => phone.grantId);
  const window = PHONE_PUSH_WINDOW_MS;

  const now = await prisma.$queryRaw<{ grantId: string; address: string }[]>`
    UPDATE "PhonePush" SET "sentAt" = now(), "pendingSince" = NULL
    WHERE "grantId" = ANY(${ids}::text[]) AND ("sentAt" IS NULL OR "sentAt" <= now() - ${window}::float8 * interval '1 millisecond')
    RETURNING "grantId", "address"`;
  const told = new Set(now.map((phone) => phone.grantId));
  const later = ids.filter((id) => !told.has(id));
  const waits = later.length
    ? await prisma.$queryRaw<{ grantId: string; waitMs: number }[]>`
        UPDATE "PhonePush" SET "pendingSince" = now()
        WHERE "grantId" = ANY(${later}::text[]) AND "pendingSince" IS NULL AND "sentAt" > now() - ${window}::float8 * interval '1 millisecond'
        RETURNING "grantId", CEIL(EXTRACT(EPOCH FROM ("sentAt" + ${window}::float8 * interval '1 millisecond' - now())) * 1000)::int AS "waitMs"`
    : [];

  await Promise.all([
    ...now.map((phone) => deliver(send, phone)),
    ...waits.map(async ({ grantId, waitMs }) => {
      // A little past the end, so the database's clock has passed it too.
      await wait(Math.max(0, waitMs) + 50);
      const [claimed] = await prisma.$queryRaw<{ address: string }[]>`
        UPDATE "PhonePush" SET "sentAt" = now(), "pendingSince" = NULL
        WHERE "grantId" = ${grantId} AND "pendingSince" IS NOT NULL AND "sentAt" <= now() - ${window}::float8 * interval '1 millisecond'
        RETURNING "address"`;
      if (claimed) await deliver(send, { grantId, address: claimed.address });
    }),
  ]);
}
