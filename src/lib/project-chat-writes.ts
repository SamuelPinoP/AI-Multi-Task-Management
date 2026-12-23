import "server-only";

// What people change in a project's chat: the messages they send, edit, pin and delete, and the room for their files. The
// website's routes and the Android app's (#746) share these, as they share the writes of tasks and events, so a message
// does the same wherever it was sent. The caller has checked that the person is in the project.
import type { Prisma, ProjectChatAttachmentUpload } from "@prisma/client";
import { after } from "next/server";
import { createActivity } from "@/lib/activity";
import type { Db } from "@/lib/db-client";
import { notifyChatPhones } from "@/lib/mobile/push-server";
import { notifyMentions } from "@/lib/notifications";
import { prisma } from "@/lib/prisma";
import {
  assertProjectChatS3Quota,
  CHAT_UPLOAD_KEEP_SECONDS,
  cleanupExpiredProjectChatUploads,
  lockProjectChatQuota,
  type ProjectChatQuotaConfig,
} from "@/lib/project-chat-quota";
// The storage's code is big, so it's loaded (`import()`) only when there are files.
import type { ProjectChatStoredAttachment } from "@/lib/project-chat-storage";
import { markChatsRead } from "@/lib/project-chat-unread";
import { notifyLive } from "@/lib/realtime-server";

/** `fromPhone`: the change was made in the Android app, so the person's own open pages hear of it too (#744). */
type ChatOrigin = { fromPhone?: boolean };

/** Whose upload or message, in which project's chat. */
type InChat = { projectId: string; userId: string };

/** A message with its author and its files, in the order they were attached. */
export const CHAT_MESSAGE_INCLUDE = {
  user: { select: { id: true, name: true, email: true } },
  attachments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} as const satisfies Prisma.ProjectCommentInclude;

/** Open tabs that show the chat fetch what changed. Phones hear of new messages only (notifyChatPhones). */
function tellTabs(projectId: string, { fromPhone = false }: ChatOrigin) {
  notifyLive({ projectIds: [projectId] }, "chat", { projectId }, { fromPhone });
}

// ---------------------------------------------------------------------------------------------------------
// Files that go straight to where they're kept, before their message

/**
 * Makes room for these files: from now on they count, each as an upload that a message can bring along for an hour
 * (CHAT_UPLOAD_KEEP_SECONDS), however soon its link stops working. Answers the uploads' IDs, in the same order. Throws a
 * ProjectChatQuotaError when they don't fit.
 */
export async function reserveChatUploads({ projectId, userId }: InChat, files: ProjectChatStoredAttachment[], config: ProjectChatQuotaConfig) {
  if (files.length === 0) return [];
  const incomingBytes = files.reduce((total, file) => (file.storageProvider === "AWS_S3" ? total + file.fileSize : total), 0);
  if (incomingBytes > 0) {
    const { deleteProjectChatAttachments } = await import("@/lib/project-chat-storage");
    await cleanupExpiredProjectChatUploads({ db: prisma, deleteStoredObjects: deleteProjectChatAttachments }).catch((error) => {
      console.error("project_chat_expired_upload_cleanup_failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    });
  }

  return prisma.$transaction(async (tx) => {
    if (incomingBytes > 0) {
      await lockProjectChatQuota(tx);
      await assertProjectChatS3Quota(tx, { userId, incomingBytes, config });
    }
    const expiresAt = new Date(Date.now() + CHAT_UPLOAD_KEEP_SECONDS * 1000);
    const ids: string[] = [];
    for (const file of files) {
      const upload = await tx.projectChatAttachmentUpload.create({ data: { projectId, userId, ...file, expiresAt }, select: { id: true } });
      ids.push(upload.id);
    }
    return ids;
  });
}

/** These uploads, in their order, with null for one that isn't there: a message took it, it was cleaned up, or it isn't this person's in this chat. */
export async function findChatUploads({ projectId, userId }: InChat, ids: string[]) {
  if (ids.length === 0) return [];
  const uploads = await prisma.projectChatAttachmentUpload.findMany({ where: { id: { in: ids }, projectId, userId } });
  const byId = new Map(uploads.map((upload) => [upload.id, upload]));
  return ids.map((id) => byId.get(id) ?? null);
}

/** An upload as the file of a message. */
export function uploadedFile({ fileName, originalName, fileType, fileSize, url, storageProvider, storageKey }: ProjectChatAttachmentUpload): ProjectChatStoredAttachment {
  return { fileName, originalName, fileType, fileSize, url, storageProvider, storageKey };
}

export const UPLOADS_GONE = "A file of this message didn't arrive in full. Send it again.";

/** Some of a message's uploads can't come along with it, so their files have to be uploaded again. */
export class UnusableUploadsError extends Error {
  constructor(
    readonly uploadIds: string[],
    message = UPLOADS_GONE,
  ) {
    super(message);
    this.name = "UnusableUploadsError";
  }
}

/**
 * Uses up the uploads that a message brings along, in its transaction. Throws an UnusableUploadsError when another message
 * took one meanwhile: the two would share its file, and deleting one of them would take it from the other.
 */
export async function takeChatUploads(tx: Db, { projectId, userId }: InChat, ids: string[]) {
  const taken: string[] = [];
  for (const id of ids) {
    const { count } = await tx.projectChatAttachmentUpload.deleteMany({ where: { id, projectId, userId } });
    if (count === 0) taken.push(id);
  }
  if (taken.length > 0) throw new UnusableUploadsError(taken);
}

// ---------------------------------------------------------------------------------------------------------
// Messages

/** Adds a message with its files, in a transaction. The phone makes the message's `id`; one from the website gets its own. */
export function addChatMessage(tx: Db, { projectId, userId }: InChat, { id, text, files }: { id?: string; text: string; files: ProjectChatStoredAttachment[] }) {
  return tx.projectComment.create({
    data: { id, projectId, userId, message: text, attachments: { create: files.map((file) => ({ ...file, userId })) } },
    include: CHAT_MESSAGE_INCLUDE,
  });
}

/**
 * What a new message does, once it's saved: its author has read the chat so far, unless `read` is false, and Activity
 * shows it. After the response, the people it mentions, the project's open pages and the other people's phones hear of it.
 */
export async function chatMessageAdded(
  {
    project,
    author,
    text,
    read = true,
  }: { project: { id: string; name: string; userId: string }; author: { id: string; name: string | null; email: string }; text: string; read?: boolean },
  origin: ChatOrigin = {},
) {
  if (read) await markChatsRead(author.id, [project.id]);
  await createActivity({
    userId: author.id,
    projectId: project.id,
    action: "COMMENTED",
    entityType: "PROJECT",
    entityId: project.id,
    message: `Added a discussion comment in project "${project.name}".`,
  });
  // "@Name" mentions reach the inbox (SMART-08).
  if (text) after(() => notifyMentions({ project, author, message: text }));
  tellTabs(project.id, origin);
  after(() => notifyChatPhones({ projectId: project.id, authorId: author.id }));
}

export const OWN_MESSAGES_ONLY = "You can only change your own messages.";

/** A message that its author wants to change, or why they can't: it isn't in this chat, or someone else wrote it. */
export async function findOwnChatMessage({ projectId, userId }: InChat, id: string) {
  const message = await prisma.projectComment.findFirst({
    where: { id, projectId },
    select: {
      id: true,
      projectId: true,
      userId: true,
      message: true,
      updatedAt: true,
      attachments: { select: { storageProvider: true, storageKey: true, fileType: true, url: true } },
    },
  });
  if (!message) return "missing" as const;
  return message.userId === userId ? message : ("someone-else's" as const);
}

type OwnChatMessage = Exclude<Awaited<ReturnType<typeof findOwnChatMessage>>, string>;

/** Changes a message's text, or pins or unpins it. Pinning alone leaves `updatedAt`, which shows that the text was edited. */
export async function editChatMessage(message: OwnChatMessage, { text, pinned }: { text?: string; pinned?: boolean }, origin: ChatOrigin = {}) {
  const edited = await prisma.projectComment.update({
    where: { id: message.id },
    data: { pinned, ...(text === undefined ? { updatedAt: message.updatedAt } : { message: text }) },
    include: CHAT_MESSAGE_INCLUDE,
  });
  tellTabs(message.projectId, origin);
  return edited;
}

/** Deletes a message and its files. The files go first: if one can't, the message stays, so it can be deleted again. */
export async function deleteChatMessage(message: OwnChatMessage, origin: ChatOrigin = {}) {
  if (message.attachments.length > 0) {
    const { deleteProjectChatAttachments } = await import("@/lib/project-chat-storage");
    await deleteProjectChatAttachments(message.attachments);
  }
  await prisma.projectComment.deleteMany({ where: { id: message.id } });
  tellTabs(message.projectId, origin);
}
