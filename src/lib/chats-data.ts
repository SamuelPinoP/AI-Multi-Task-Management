import "server-only";
import { formatChatTime, messagePreview, sortChatSummaries, teammateCount, type ChatSummary } from "@/lib/chats";
import { prisma } from "@/lib/prisma";
import { projectAccessWhereForProject } from "@/lib/project-access";
import { chatNewSince, chatProjectsWhere, getChatUnreadCounts } from "@/lib/project-chat-unread";
import { PROJECT_CHAT_GUEST_UPLOADS_MESSAGE, projectChatGuestUploadsEnabled } from "@/lib/project-chat-quota";
import { getUserTimeZone } from "@/lib/user-time-server";

type ChatUser = { id: string; name: string | null; email: string; isGuest: boolean };

/** The owner plus everyone else on the team (members without an account included). */
function peopleCount(project: { userId: string; members: { userId: string | null }[] }) {
  return 1 + project.members.filter((member) => member.userId !== project.userId).length;
}

function firstName(user: { name: string | null; email: string }) {
  return (user.name || user.email).trim().split(/[\s@]/)[0] || user.email;
}

/** The person's project chats, each with its last message and unread count, in the order of the Chats hub and the phone's list (#746). */
export async function loadProjectChats(userId: string) {
  const projects = await prisma.project.findMany({
    where: chatProjectsWhere(userId),
    select: {
      id: true,
      name: true,
      color: true,
      photo: { select: { updatedAt: true } },
      userId: true,
      members: { select: { userId: true, role: true } },
      comments: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          message: true,
          createdAt: true,
          user: { select: { id: true, name: true, email: true } },
          _count: { select: { attachments: true } },
        },
      },
    },
  });
  const unread = await getChatUnreadCounts(userId, projects.map((project) => project.id));

  return sortChatSummaries(
    projects.map((project) => {
      const last = project.comments[0];
      return {
        projectId: project.id,
        name: project.name,
        color: project.color,
        photoUpdatedAt: project.photo?.updatedAt.toISOString() ?? null,
        memberCount: peopleCount(project),
        unread: unread.get(project.id) ?? 0,
        teammates: teammateCount(project, userId),
        lastMessage: last ? { ...last, files: last._count.attachments, at: last.createdAt.toISOString() } : null,
      };
    }),
  );
}

/** One row per project chat, sorted for the Chats hub. */
export async function getChatSummaries(user: ChatUser): Promise<ChatSummary[]> {
  const [chats, timeZone] = await Promise.all([loadProjectChats(user.id), getUserTimeZone()]);
  const now = new Date();
  return chats.map(({ lastMessage: last, ...chat }) => ({
    ...chat,
    lastMessage: last
      ? {
          author: last.user.id === user.id ? "You" : firstName(last.user),
          text: messagePreview(last.message),
          attachmentCount: last.files,
          at: last.at,
          timeLabel: formatChatTime(last.createdAt, now, timeZone),
        }
      : null,
  }));
}

export type OpenedProjectChat = NonNullable<Awaited<ReturnType<typeof openProjectChat>>>;

/**
 * Loads a project's chat for a page that shows it, and marks it read.
 * `newSince` is the previous read mark (or the start of the unread window),
 * so the chat can show where the new messages begin.
 */
export async function openProjectChat(projectId: string, user: ChatUser) {
  const project = await prisma.project.findFirst({
    where: projectAccessWhereForProject(projectId, user.id),
    select: {
      id: true,
      name: true,
      color: true,
      photo: { select: { updatedAt: true } },
      userId: true,
      members: { select: { userId: true, role: true } },
      comments: {
        orderBy: { createdAt: "asc" },
        include: { user: { select: { name: true, email: true } }, attachments: { orderBy: { createdAt: "asc" } } },
      },
    },
  });
  if (!project) return null;

  const newSince = await chatNewSince(user.id, project.id, { read: true });

  return {
    id: project.id,
    name: project.name,
    color: project.color,
    photoUpdatedAt: project.photo?.updatedAt.toISOString() ?? null,
    /** Like the name and color, only the owner changes the photo (#403). */
    canChangePhoto: project.userId === user.id,
    memberCount: peopleCount(project),
    attachmentsDisabledMessage:
      user.isGuest && !projectChatGuestUploadsEnabled() ? PROJECT_CHAT_GUEST_UPLOADS_MESSAGE : undefined,
    newSince: newSince.toISOString(),
    initialComments: project.comments.map((comment) => ({
      id: comment.id,
      message: comment.message,
      pinned: comment.pinned,
      createdAt: comment.createdAt.toISOString(),
      updatedAt: comment.updatedAt.toISOString(),
      author: { name: comment.user.name, email: comment.user.email },
      attachments: comment.attachments.map((attachment) => ({
        id: attachment.id,
        fileName: attachment.fileName,
        originalName: attachment.originalName,
        fileType: attachment.fileType,
        fileSize: attachment.fileSize,
        url: attachment.url,
        createdAt: attachment.createdAt.toISOString(),
      })),
    })),
  };
}
