import "server-only";

// The mailbox (#743): an attached file goes to the cloud once, every other device of everyone who can see its note or
// task downloads it, and then it's deleted from there, after a week at most. Devices do the work: each says what it
// keeps and is told everything it has to do in one request, its check-in, so AI Multi only signs links and keeps the
// record. The rules are in mailbox-core.ts, and the bucket is in waiting-files.ts.
import type { Prisma } from "@prisma/client";
import type { CheckIn, CheckInAnswer, SendLink } from "@/lib/attachments/core";
import {
  isStillNeeded,
  NO_ROOM_AGAIN_SECONDS,
  peopleWhoSee,
  reconcile,
  type SeenItem,
  sendsIn,
  soonest,
  WAITING_CLEANUP_MS,
  WAITING_DAYS,
} from "@/lib/attachments/mailbox-core";
import { waitingFileKey, waitingFileStore } from "@/lib/attachments/waiting-files";
import { currentSessionToken } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { EXPIRED_UPLOAD_CLEANUP_GRACE_MS, lockProjectChatQuota, projectChatQuotaConfig, projectChatQuotaRejection, waitingFilesUsage } from "@/lib/project-chat-quota";
import { projectAccessWhere } from "@/lib/project-access-core";
import type { LiveScope } from "@/lib/realtime-core";

/** The most files a device is given to download, or to send, at a time: it asks for the next ones once it's done. */
const GET_MAX = 20;
const SEND_MAX = 5;

/** A device that keeps files: a browser, for as long as it's signed in. */
export type Device = { id: string; userId: string; sessionId: string | null };

/** What says who can see a note or task. */
export const SEEN_ITEM = {
  userId: true,
  projectId: true,
  project: { select: { userId: true, members: { select: { userId: true } } } },
} as const;

/** An attachment's file, with what says who still needs it: the item it's on, and the sign-ins that have it or had it removed. */
type FileInUse = { item: SeenItem; served: (string | null)[] };

/**
 * Attachments on the notes and tasks a person can see (`visibleNoteWhere`, `visibleTaskWhere`), those in the trash too:
 * what's put back still has its files.
 */
export function visibleAttachmentWhere(userId: string) {
  const seen = { OR: [{ userId }, { project: projectAccessWhere(userId) }] };
  return { OR: [{ note: seen }, { task: seen }] } satisfies Prisma.AttachmentWhereInput;
}

/** This browser, as a device that keeps files: it's one for as long as it's signed in. Null without a session. */
export async function thisDevice(userId: string): Promise<Device | null> {
  const token = await currentSessionToken();
  const session = token ? await prisma.session.findFirst({ where: { token, userId }, select: { id: true, device: { select: { id: true } } } }) : null;
  if (!session) return null;
  if (session.device) return { id: session.device.id, userId, sessionId: session.id };
  // Two requests at once make one.
  await prisma.device.createMany({ data: [{ userId, sessionId: session.id }], skipDuplicates: true });
  const device = await prisma.device.findUnique({ where: { sessionId: session.id }, select: { id: true } });
  return device && { id: device.id, userId, sessionId: session.id };
}

/**
 * A short string that changes whenever this browser may have something to do: a file was attached, sent, asked for or
 * deleted, or its person can see others than before. It also changes with the sign-in, since a new one has said nothing
 * yet. Empty when there's nothing at all. The pages bring it with the sidebar's counts (src/lib/workspace-nav.ts), and a
 * browser checks in when it isn't the one its last check-in answered.
 */
export async function filesVersion(userId: string): Promise<string> {
  const token = await currentSessionToken();
  const [row] = await prisma.$queryRaw<Array<{ files: string | null; device: string | null }>>`
    WITH my_projects AS (
      SELECT "id" FROM "Project" WHERE "userId" = ${userId}
      UNION
      SELECT "projectId" FROM "ProjectMember" WHERE "userId" = ${userId}
    ),
    my_files AS (
      SELECT a."id", a."changedAt" FROM "Attachment" a JOIN "Note" n ON n."id" = a."noteId"
      WHERE n."userId" = ${userId} OR n."projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL
      SELECT a."id", a."changedAt" FROM "Attachment" a JOIN "Task" t ON t."id" = a."taskId"
      WHERE t."userId" = ${userId} OR t."projectId" IN (SELECT "id" FROM my_projects)
    )
    SELECT
      (SELECT md5(string_agg("id" || extract(epoch FROM "changedAt"), ',' ORDER BY "id")) FROM my_files) AS "files",
      (SELECT d."id" FROM "Device" d JOIN "Session" s ON s."id" = d."sessionId" WHERE s."token" = ${token}) AS "device"`;
  return row?.files || row?.device ? `${row.device ?? ""}.${row.files ?? ""}` : "";
}

/** Those of these files that a device still needs: one where someone who can see the item is signed in, without the file. */
export async function stillNeeded<File extends FileInUse>(files: File[]): Promise<File[]> {
  const people = files.map((file) => peopleWhoSee(file.item));
  const signIns = await prisma.session.findMany({
    where: { userId: { in: [...new Set(people.flat())] }, expiresAt: { gt: new Date() } },
    select: { id: true, userId: true },
  });
  return files.filter((file, index) => isStillNeeded(people[index], signIns, file.served));
}

/** Deletes files from the cloud, then their rows. One that couldn't be deleted keeps its row, for the daily cleanup to try again. */
export async function takeOut(keys: string[]) {
  const store = waitingFileStore();
  if (!store || !keys.length) return 0;
  const results = await Promise.allSettled(keys.map((key) => store.remove(key)));
  const deleted = keys.filter((_, index) => results[index].status === "fulfilled");
  if (deleted.length < keys.length) console.error("waiting_file_delete_failed", { failed: keys.length - deleted.length });
  return (await prisma.waitingFile.deleteMany({ where: { key: { in: deleted } } })).count;
}

/** Deletes from the cloud the files every device has now. */
async function takeOutDelivered(where: Prisma.WaitingFileWhereInput) {
  const stored = await prisma.waitingFile.findMany({
    where: { ...where, storedAt: { not: null } },
    select: {
      key: true,
      attachment: { select: { note: { select: SEEN_ITEM }, task: { select: SEEN_ITEM }, copies: { select: { device: { select: { sessionId: true } } } } } },
    },
  });
  const files = stored.flatMap(({ key, attachment }) => {
    const item = attachment?.note ?? attachment?.task;
    return attachment && item ? [{ key, item, served: attachment.copies.map((copy) => copy.device.sessionId) }] : [];
  });
  if (!files.length) return 0;
  const needed = new Set((await stillNeeded(files)).map((file) => file.key));
  return takeOut(files.map((file) => file.key).filter((key) => !needed.has(key)));
}

/** Makes room in the cloud for files this device has, and gives it a link to send each. Those that don't fit stay on it. */
export async function makeRoom(device: Device, files: { id: string; size: number; checksum: string }[], now: Date): Promise<{ send: SendLink[]; noRoom: string[] }> {
  if (!files.length) return { send: [], noRoom: [] };
  const store = waitingFileStore();
  if (!store) return { send: [], noRoom: files.map((file) => file.id) };

  const config = projectChatQuotaConfig();
  const sender = { userId: device.userId, deviceId: device.id, sendBy: new Date(now.getTime() + store.linkSeconds * 1000) };
  const noRoom: string[] = [];
  const fits: { key: string; attachmentId: string; size: number; checksum: string }[] = [];
  await prisma.$transaction(async (tx) => {
    await lockProjectChatQuota(tx);
    let usage = await waitingFilesUsage(tx, device.userId);
    const waiting = await tx.waitingFile.findMany({ where: { attachmentId: { in: files.map((file) => file.id) } } });
    for (const { id, size, checksum } of files) {
      const earlier = waiting.find((file) => file.attachmentId === id);
      // Another device sent it, or is sending it.
      if (earlier && (earlier.storedAt || (earlier.deviceId !== device.id && earlier.sendBy > now))) continue;
      // One this device started, or another never finished, has its room already.
      const others = {
        totalBytes: usage.totalBytes - (earlier?.size ?? 0),
        userBytes: usage.userBytes - (earlier?.userId === device.userId ? earlier.size : 0),
      };
      if (projectChatQuotaRejection({ config, usage: others, incomingBytes: size })) {
        noRoom.push(id);
        continue;
      }
      usage = { totalBytes: others.totalBytes + size, userBytes: others.userBytes + size };
      const file = { key: waitingFileKey(id), attachmentId: id, size };
      await tx.waitingFile.upsert({ where: { key: file.key }, create: { ...file, ...sender }, update: { ...file, ...sender } });
      fits.push({ ...file, checksum });
    }
  });
  const send = await Promise.all(fits.map(async (file) => ({ id: file.attachmentId, checksum: file.checksum, ...(await store.uploadLink(file)) })));
  return { send, noRoom };
}

/** Records what the device keeps, and says which files it has to delete and which it has gained. */
async function recordHeld(device: Device, said: CheckIn) {
  const recorded = await prisma.attachmentCopy.findMany({ where: { deviceId: device.id }, select: { attachmentId: true, removedAt: true } });
  const named = new Set([...said.held, ...recorded.map((copy) => copy.attachmentId), ...said.sent, ...said.wanted, ...said.removed, ...said.damaged]);
  const seen = named.size
    ? await prisma.attachment.findMany({ where: { AND: [{ id: { in: [...named] } }, visibleAttachmentWhere(device.userId)] }, select: { id: true } })
    : [];
  const visible = new Set(seen.map((attachment) => attachment.id));
  const { drop, gained, lost } = reconcile({ held: said.held, visible, recorded });
  // Someone who asks for a file again wants it here after all.
  const wantedBack = recorded.filter((copy) => copy.removedAt && said.wanted.includes(copy.attachmentId)).map((copy) => copy.attachmentId);
  const changed = [...lost, ...gained, ...wantedBack];
  if (changed.length) {
    await prisma.$transaction([
      prisma.attachmentCopy.deleteMany({ where: { deviceId: device.id, attachmentId: { in: changed } } }),
      prisma.attachmentCopy.createMany({ data: gained.map((attachmentId) => ({ attachmentId, deviceId: device.id })), skipDuplicates: true }),
    ]);
  }
  return { visible, drop, gained };
}

/** Remembers which files someone removed from this device, except those no other device has and the cloud doesn't either. */
async function removeHere(device: Device, ids: string[], now: Date) {
  if (!ids.length) return { removed: [], last: [] };
  const elsewhere = await prisma.attachment.findMany({
    where: {
      id: { in: ids },
      OR: [{ waiting: { storedAt: { not: null } } }, { copies: { some: { deviceId: { not: device.id }, removedAt: null } } }],
    },
    select: { id: true },
  });
  const removed = elsewhere.map((attachment) => attachment.id);
  await prisma.$transaction(
    removed.map((attachmentId) =>
      prisma.attachmentCopy.upsert({
        where: { attachmentId_deviceId: { attachmentId, deviceId: device.id } },
        create: { attachmentId, deviceId: device.id, removedAt: now },
        update: { removedAt: now },
      }),
    ),
  );
  return { removed, last: ids.filter((id) => !removed.includes(id)) };
}

/** Makes the files this device finished sending available to the others. Returns who can get them. */
async function recordSent(device: Device, ids: string[], now: Date): Promise<LiveScope[]> {
  const store = waitingFileStore();
  if (!store || !ids.length) return [];
  const sent = await prisma.waitingFile.findMany({
    where: { attachmentId: { in: ids }, deviceId: device.id, storedAt: null },
    select: { key: true, size: true, attachment: { select: { id: true, note: { select: SEEN_ITEM }, task: { select: SEEN_ITEM } } } },
  });
  const checked = await Promise.all(sent.map(async ({ key, size, attachment }) => (attachment && (await store.hasArrived({ key, size, attachmentId: attachment.id })) ? { key, attachment } : null)));
  const arrived = checked.filter((file) => file !== null);
  if (!arrived.length) return [];
  await prisma.$transaction([
    prisma.waitingFile.updateMany({ where: { key: { in: arrived.map((file) => file.key) } }, data: { storedAt: now } }),
    prisma.attachment.updateMany({ where: { id: { in: arrived.map((file) => file.attachment.id) } }, data: { askedAt: null, askedById: null, changedAt: now } }),
  ]);
  return arrived.map(({ attachment }) => {
    const item = (attachment.note ?? attachment.task)!;
    return { userIds: [item.userId], projectIds: [item.projectId] };
  });
}

/** Takes files that aren't what was attached, or aren't there, out of the cloud, so they're sent again. A device checks its copy before it does. */
async function discardDamaged(ids: string[]) {
  if (!ids.length) return;
  const damaged = await prisma.waitingFile.findMany({ where: { attachmentId: { in: ids }, storedAt: { not: null } }, select: { key: true } });
  if (!damaged.length) return;
  console.error("waiting_file_damaged", { files: damaged.length });
  await takeOut(damaged.map((file) => file.key));
}

/** Asks the devices that have these files to send them. Returns the ones none has, and whose devices to ask. */
async function askFor(device: Device, ids: string[], now: Date): Promise<{ gone: string[]; tell: LiveScope[] }> {
  if (!ids.length) return { gone: [], tell: [] };
  const away = await prisma.attachment.findMany({
    where: { id: { in: ids }, OR: [{ waiting: null }, { waiting: { storedAt: null } }] },
    select: { id: true, askedAt: true, copies: { where: { removedAt: null, deviceId: { not: device.id } }, select: { device: { select: { userId: true } } } } },
  });
  const ask = away.filter((file) => file.copies.length > 0 && !file.askedAt);
  if (ask.length) {
    await prisma.attachment.updateMany({
      where: { id: { in: ask.map((file) => file.id) }, askedAt: null },
      data: { askedAt: now, askedById: device.userId, changedAt: now },
    });
  }
  return {
    gone: away.filter((file) => file.copies.length === 0).map((file) => file.id),
    // The person who asks is named too: their other devices are asked first.
    tell: ask.map((file) => ({ userIds: [device.userId, ...file.copies.map((copy) => copy.device.userId)] })),
  };
}

/** The files waiting in the cloud for this device, with links to download them: the ones wanted first, then the smallest. */
async function filesToGet(device: Device, wanted: string[], now: Date): Promise<CheckInAnswer["get"]> {
  const store = waitingFileStore();
  if (!store) return [];
  const waiting = await prisma.attachment.findMany({
    where: {
      AND: [
        visibleAttachmentWhere(device.userId),
        { waiting: { storedAt: { gt: new Date(now.getTime() - WAITING_DAYS * 24 * 60 * 60_000) } }, copies: { none: { deviceId: device.id } } },
      ],
    },
    orderBy: [{ size: "asc" }, { id: "asc" }],
    select: { id: true, type: true, size: true, checksum: true, waiting: { select: { key: true } } },
  });
  const first = [...waiting.filter((file) => wanted.includes(file.id)), ...waiting.filter((file) => !wanted.includes(file.id))].slice(0, GET_MAX);
  return Promise.all(first.map(async ({ waiting: file, ...attachment }) => ({ ...attachment, url: await store.downloadLink({ key: file!.key, attachmentId: attachment.id }) })));
}

/** The files this device has that someone's device needs and nobody is sending, with links to send them. */
async function filesToSend(device: Device, now: Date) {
  const rows = await prisma.attachment.findMany({
    where: {
      AND: [
        visibleAttachmentWhere(device.userId),
        { askedAt: { not: null }, copies: { some: { deviceId: device.id, removedAt: null } } },
        { OR: [{ waiting: null }, { waiting: { storedAt: null } }] },
      ],
    },
    orderBy: [{ askedAt: "asc" }, { size: "asc" }],
    select: {
      id: true,
      size: true,
      checksum: true,
      askedAt: true,
      askedById: true,
      waiting: { select: { deviceId: true, sendBy: true } },
      note: { select: SEEN_ITEM },
      task: { select: SEEN_ITEM },
      copies: { select: { deviceId: true, removedAt: true, device: { select: { userId: true, sessionId: true } } } },
    },
  });
  if (!rows.length) return { send: [], noRoom: [], delays: [] };

  const asked = rows.map((file) => ({ ...file, item: (file.note ?? file.task)!, served: file.copies.map((copy) => copy.device.sessionId) }));
  const needed = await stillNeeded(asked);
  const forNobody = asked.filter((file) => !needed.includes(file)).map((file) => file.id);
  if (forNobody.length) await prisma.attachment.updateMany({ where: { id: { in: forNobody } }, data: { askedAt: null, askedById: null } });

  const delays: number[] = [];
  const mine: typeof needed = [];
  for (const file of needed) {
    const holders = file.copies.filter((copy) => !copy.removedAt).map((copy) => ({ deviceId: copy.deviceId, userId: copy.device.userId }));
    const sending = file.waiting && file.waiting.deviceId !== device.id ? file.waiting.sendBy.getTime() - now.getTime() : 0;
    const wait = Math.max(sending, sendsIn({ askedAt: file.askedAt!, askedById: file.askedById, holders }, device, now));
    if (wait > 0) delays.push(wait);
    else mine.push(file);
  }
  const { send, noRoom } = await makeRoom(device, mine.slice(0, SEND_MAX), now);
  if (noRoom.length) delays.push(NO_ROOM_AGAIN_SECONDS * 1000);
  return { send, noRoom, delays };
}

/**
 * A device says what it keeps and what it did, and gets everything it has to do (`CheckInAnswer`). `tell` is whose open
 * pages have something to do now. Every step can be repeated: a check-in whose answer got lost is made good by the next.
 */
export async function checkIn(device: Device, said: CheckIn, now = new Date()): Promise<{ answer: CheckInAnswer; tell: LiveScope[] }> {
  const { visible, drop, gained } = await recordHeld(device, said);
  const seen = (ids: string[]) => ids.filter((id) => visible.has(id));
  const elsewhere = (ids: string[]) => seen(ids).filter((id) => !said.held.includes(id));

  const { removed, last } = await removeHere(device, seen(said.removed), now);
  const sentTo = await recordSent(device, seen(said.sent), now);
  await discardDamaged(elsewhere(said.damaged));
  const wanted = elsewhere([...said.wanted, ...said.damaged]);
  const { gone, tell } = await askFor(device, wanted, now);
  if (gained.length || removed.length) await takeOutDelivered({ attachmentId: { in: [...gained, ...removed] } });

  // Read before what there is to do, so anything that comes up meanwhile makes it another.
  const version = await filesVersion(device.userId);
  const [get, { send, noRoom, delays }] = await Promise.all([filesToGet(device, wanted, now), filesToSend(device, now)]);
  return { answer: { version, get, send, noRoom, drop, gone, last, again: soonest(delays) }, tell: [...sentTo, ...tell] };
}

/** The files no other device has, and the cloud doesn't either: logging out of this one loses them for everyone. */
export async function onlyOnDevice(device: Device) {
  return prisma.attachment.findMany({
    where: {
      AND: [
        visibleAttachmentWhere(device.userId),
        { copies: { some: { deviceId: device.id, removedAt: null }, none: { deviceId: { not: device.id }, removedAt: null } } },
        { OR: [{ waiting: null }, { waiting: { storedAt: null } }] },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: { id: true, name: true },
  });
}

/**
 * Deletes from the cloud, once a day, what a check-in couldn't: files about to be a week old, files whose attachment is
 * gone, those a device never finished sending, and those nobody needs any more. Returns how many.
 */
export async function cleanUpWaitingFiles(now = new Date()) {
  const old = await prisma.waitingFile.findMany({
    where: {
      OR: [
        { attachmentId: null },
        { storedAt: { lt: new Date(now.getTime() - WAITING_CLEANUP_MS) } },
        { storedAt: null, sendBy: { lt: new Date(now.getTime() - EXPIRED_UPLOAD_CLEANUP_GRACE_MS) } },
      ],
    },
    select: { key: true },
  });
  return (await takeOut(old.map((file) => file.key))) + (await takeOutDelivered({}));
}
