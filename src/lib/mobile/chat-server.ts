import "server-only";

// Project chats in the Android app (#746), wired to the database: what each request goes through first, and what the
// phone reads. The rules and the shapes are in chat-core.ts. What the phone changes goes through
// src/lib/project-chat-writes.ts, as on the website.
import type { Prisma } from "@prisma/client";
import { loadProjectChats } from "@/lib/chats-data";
import { authorizeMobileRequest, type MobileCaller } from "@/lib/mobile/access";
import {
  CHAT_FAILED,
  CHAT_GONE,
  CHAT_MAX_CHANGES,
  CHAT_PAGE_MESSAGES,
  encodeChatCursor,
  encodePageEnd,
  phoneLastMessage,
  phoneMessage,
  readChatCursor,
  type PageEnd,
} from "@/lib/mobile/chat-core";
import { prisma } from "@/lib/prisma";
import { projectAccessWhere, projectEditWhere } from "@/lib/project-access";
import { isProjectChatQuotaError } from "@/lib/project-chat-quota";
import { chatNewSince } from "@/lib/project-chat-unread";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";

const NO_STORE = { "Cache-Control": "no-store" };

export function answer(body: unknown, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

export function problem(status: number, error: string) {
  return answer({ error }, status);
}

type Scope = "read" | "write";

/** Answers a request about someone's chats: with the app's token, within the limits. `write` is for what changes a chat for others. */
export async function forPerson(request: Request, scope: Scope, work: (caller: MobileCaller) => Promise<Response>) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma, scope });
  if (!access.ok) return access.response;
  try {
    for (const rule of [RATE_LIMITS.mobileChatUser, RATE_LIMITS.mobileChatDay]) {
      const limit = await consumeRateLimit(rule, access.caller.userId);
      if (!limit.allowed) return rateLimitedResponse("chat requests", limit);
    }
    return await work(access.caller);
  } catch (error) {
    // No room for the files.
    if (isProjectChatQuotaError(error)) return problem(error.status, error.message);
    console.error("mobile_chat_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    return problem(500, CHAT_FAILED);
  }
}

/** The same about one project's chat, for someone in the project. */
export function inChat(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
  scope: Scope,
  work: (caller: MobileCaller, project: { id: string; name: string; userId: string }) => Promise<Response>,
) {
  return forPerson(request, scope, async (caller) => {
    const { projectId } = await context.params;
    const theirs = scope === "write" ? projectEditWhere(caller.userId) : projectAccessWhere(caller.userId);
    const project = await prisma.project.findFirst({ where: { id: projectId, ...theirs }, select: { id: true, name: true, userId: true } });
    return project ? work(caller, project) : problem(404, CHAT_GONE);
  });
}

/** The person's chats, as the website's Chats page lists them. */
export async function listChats(userId: string) {
  const chats = await loadProjectChats(userId);
  return chats.map(({ projectId, name, color, memberCount, unread, lastMessage }) => ({
    projectId,
    name,
    color,
    people: memberCount,
    unread,
    lastMessage: lastMessage && phoneLastMessage(lastMessage, userId),
  }));
}

const MESSAGE_SELECT = {
  id: true,
  message: true,
  pinned: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, name: true, email: true } },
  attachments: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, fileName: true, originalName: true, fileType: true, fileSize: true },
  },
} as const satisfies Prisma.ProjectCommentSelect;

/** Whose copy of which project's chat. */
type PhoneChat = { projectId: string; userId: string };

/** A page of messages, oldest first: the newest ones, or those before `end`. `older` gets the page before it, if there is one. */
export async function messagePage({ projectId, userId }: PhoneChat, end: PageEnd | null) {
  const rows = await prisma.projectComment.findMany({
    where: { projectId, ...(end && { createdAt: { lte: end.createdAt }, OR: [{ createdAt: { lt: end.createdAt } }, { id: { lt: end.id } }] }) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: CHAT_PAGE_MESSAGES + 1,
    select: MESSAGE_SELECT,
  });
  const page = rows.slice(0, CHAT_PAGE_MESSAGES).reverse();
  return { messages: page.map((row) => phoneMessage(row, userId)), older: rows.length > page.length ? encodePageEnd(page[0]) : null };
}

/** The messages that changed after `known`, the last change the phone has, and the last one now. Null when that's too many, or can't be told. */
async function changedSince(projectId: string, known: bigint) {
  const changes = await prisma.projectChatChange.findMany({
    where: { projectId, id: { gt: known } },
    orderBy: { id: "asc" },
    take: CHAT_MAX_CHANGES + 1,
    select: { id: true, messageId: true },
  });
  const ids = new Set<string>();
  for (const { messageId } of changes) {
    if (messageId === null) return null;
    ids.add(messageId);
  }
  return changes.length > CHAT_MAX_CHANGES ? null : { ids: [...ids], last: changes.at(-1)?.id ?? known };
}

/**
 * What the phone needs to show a chat as it is now: what changed since its cursor, or the newest messages when it has
 * none that works. `read` also marks the chat as read.
 *
 * The order keeps anything from slipping between two requests. The read mark comes first, so a message that arrives
 * meanwhile stays unread; and the last change comes before the messages, so one that changes meanwhile comes again.
 */
export async function openChat({ projectId, userId }: PhoneChat, { since, read }: { since: string | null; read: boolean }) {
  const now = Date.now();
  const newSince = (await chatNewSince(userId, projectId, { read })).toISOString();
  const cursor = since === null ? null : readChatCursor(since, projectId, now);
  const changed = cursor && (await changedSince(projectId, cursor.change));

  if (changed) {
    const { ids, last } = changed;
    const rows = ids.length
      ? await prisma.projectComment.findMany({ where: { id: { in: ids }, projectId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: MESSAGE_SELECT })
      : [];
    const there = new Set(rows.map((row) => row.id));
    return {
      reset: false,
      messages: rows.map((row) => phoneMessage(row, userId)),
      deleted: ids.filter((id) => !there.has(id)),
      cursor: encodeChatCursor({ projectId, change: last, at: now }),
      newSince,
    };
  }

  const { _max } = await prisma.projectChatChange.aggregate({ where: { projectId }, _max: { id: true } });
  const { messages, older } = await messagePage({ projectId, userId }, null);
  return { reset: true, messages, deleted: [], older, cursor: encodeChatCursor({ projectId, change: _max.id ?? BigInt(0), at: now }), newSince };
}
