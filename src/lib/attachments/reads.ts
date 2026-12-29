import "server-only";

// What pages and the Android app's sync read about attachments (#743, #748): the ones on an item, a preview, and whether a
// device has something to do. Every page's function loads this, so it stays without the mailbox (mailbox.ts) and the bucket
// (waiting-files.ts), whose library takes about 100 ms of CPU to load each time a function starts.
import { Prisma } from "@prisma/client";
import { openAttachmentWhere, visibleAttachmentsSql, visibleAttachmentWhere } from "@/lib/attachments/items";
import { currentSessionToken } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/** An attachment as an `AttachmentView`. */
export const VIEW = {
  id: true,
  name: true,
  type: true,
  size: true,
  checksum: true,
  previewType: true,
  createdAt: true,
  recordingSeconds: true,
  recordingWords: true,
  user: { select: { id: true, name: true } },
} as const;

/** The attachments this person gets with an item, as `AttachmentView`s and in the order they were added or recorded, for any query that brings a note or a task. */
export function attachmentsFor(userId: string) {
  return {
    where: visibleAttachmentWhere(userId),
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: VIEW,
  } satisfies Prisma.Note$attachmentsArgs & Prisma.Task$attachmentsArgs;
}

/** An attachment's preview, for someone who gets the item's files. */
export async function attachmentPreview(userId: string, id: string) {
  const attachment = await prisma.attachment.findFirst({ where: { AND: [{ id }, openAttachmentWhere(userId)] }, select: { previewType: true, preview: true } });
  return attachment?.preview && attachment.previewType ? { type: attachment.previewType, bytes: attachment.preview } : null;
}

/**
 * A short string that changes whenever a device may have something to do: a file was attached, sent, asked for or
 * deleted, or its person can see others than before. It also changes with the sign-in, since a new one has said nothing
 * yet. A device checks in when it isn't the one its last check-in answered. `device` selects the device's ID, if it is one.
 */
async function versionFor(userId: string, device: Prisma.Sql) {
  const [row] = await prisma.$queryRaw<Array<{ files: string | null; device: string | null }>>`
    SELECT
      (SELECT md5(string_agg("id" || extract(epoch FROM "changedAt"), ',' ORDER BY "id")) FROM (${visibleAttachmentsSql(userId)}) AS theirs) AS "files",
      (${device}) AS "device"`;
  return `${row.device ?? ""}.${row.files ?? ""}`;
}

/** This browser's, which the pages bring with the sidebar's counts (src/lib/workspace-nav.ts). Empty when there's nothing at all. */
export async function filesVersion(userId: string): Promise<string> {
  const token = await currentSessionToken();
  const version = await versionFor(userId, Prisma.sql`SELECT d."id" FROM "Device" d JOIN "Session" s ON s."id" = d."sessionId" WHERE s."token" = ${token}`);
  return version === "." ? "" : version;
}

/** A device's own, which its check-in answers. */
export function deviceFilesVersion(device: { id: string; userId: string }): Promise<string> {
  return versionFor(device.userId, Prisma.sql`SELECT ${device.id}::text`);
}

/** A phone's, which its sync brings (src/lib/mobile/sync-server.ts). Never empty, so a phone also checks in when there are no files yet. */
export function phoneFilesVersion(userId: string, grantId: string): Promise<string> {
  return versionFor(userId, Prisma.sql`SELECT "id" FROM "Device" WHERE "grantId" = ${grantId}`);
}
