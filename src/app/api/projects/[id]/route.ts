import { ProjectStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireApiUser } from "@/lib/auth";
import { NextResponse } from "next/server";
import { isPriority, type Priority } from "@/lib/priority";
import {
  canEditProjectContent,
  canManageProjectMembers,
  getProjectAccess,
  getProjectAccessForUser,
  projectAccessWhereForProject,
  unauthorizedProjectResponse,
} from "@/lib/project-access";
import { OWNER_INVITATION_SELECT, ownerInvitationJson } from "@/lib/project-invitations";
import { deleteProjectChatAttachments } from "@/lib/project-chat-storage";
import { calendarFeedUserIds, refreshCalendarFeeds } from "@/lib/calendar-feed-store";
import { OMIT_GITHUB_CONNECTION } from "@/lib/github-connect-core";
import { liveAudience, notifyLive } from "@/lib/realtime-server";


type RouteContext = {
  params: Promise<{ id: string }>;
};

function parseProjectStatus(value: unknown): ProjectStatus | null {
  if (typeof value !== "string") return null;
  return Object.values(ProjectStatus).includes(value as ProjectStatus) ? (value as ProjectStatus) : null;
}

export async function GET(_req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { id } = await context.params;

    if (!id) {
      return NextResponse.json({ error: "Project id is required" }, { status: 400 });
    }

    const project = await prisma.project.findFirst({
      where: projectAccessWhereForProject(id, user.id),
      omit: OMIT_GITHUB_CONNECTION,
      include: {
        notes: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            title: true,
            content: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        members: {
          orderBy: { createdAt: "asc" },
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
        invitations: {
          where: { status: "PENDING" },
          orderBy: { createdAt: "desc" },
          select: OWNER_INVITATION_SELECT,
        },
        comments: {
          orderBy: { createdAt: "asc" },
          include: {
            user: {
              select: { id: true, name: true, email: true },
            },
            attachments: { orderBy: { createdAt: "asc" } },
          },
        },
      },
    });

    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    const access = getProjectAccessForUser(project, user.id);
    return NextResponse.json({
      ...project,
      // Invitee emails are for the people who manage members: the owner and admins (#385).
      invitations: canManageProjectMembers(access) ? project.invitations.map(ownerInvitationJson) : [],
      accessLevel: access?.accessLevel ?? "OWNER",
      memberRole: access?.memberRole ?? "OWNER",
    });
  } catch (error) {
    console.error("GET /api/projects/[id] error:", error);
    return NextResponse.json({ error: "Failed to fetch project" }, { status: 500 });
  }
}

export async function PATCH(req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { id } = await context.params;
    if (!id) return NextResponse.json({ error: "Project id is required" }, { status: 400 });

    const body = await req.json();
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    if (body.priority !== undefined && !isPriority(body.priority)) {
      return NextResponse.json({ error: "Invalid priority" }, { status: 400 });
    }

    // The priority alone (#361) is planning, like editing tasks: every member may change it.
    const details = ["name", "description", "color", "status"].some((key) => key in body);
    if (!details) {
      if (!isPriority(body.priority)) return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
      const access = await getProjectAccess(id, user.id);
      if (!access) return NextResponse.json({ error: "Project not found" }, { status: 404 });
      if (!canEditProjectContent(access)) {
        return NextResponse.json(unauthorizedProjectResponse("change the priority"), { status: 403 });
      }
      const project = await prisma.project.update({ where: { id }, omit: OMIT_GITHUB_CONNECTION, data: { priority: body.priority } });
      return NextResponse.json(project);
    }

    // Name, description, color and status stay the owner's.
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const descriptionInput = typeof body.description === "string" ? body.description.trim() : "";
    const colorInput = typeof body.color === "string" ? body.color.trim() : "";
    const statusInput = parseProjectStatus(body.status);

    if (!name) return NextResponse.json({ error: "Name is required" }, { status: 400 });

    const data: { name: string; description: string | null; color: string | null; status?: ProjectStatus; priority?: Priority } = {
      name,
      description: descriptionInput || null,
      color: colorInput || null,
    };

    if (statusInput) data.status = statusInput;
    if (isPriority(body.priority)) data.priority = body.priority;

    const updated = await prisma.project.updateMany({ where: { id, userId: user.id }, data });
    if (updated.count === 0) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    // Feeds name the project in each item's description.
    refreshCalendarFeeds({ projectIds: [id] });
    notifyLive({ projectIds: [id] });

    const project = await prisma.project.findUnique({ where: { id }, omit: OMIT_GITHUB_CONNECTION });
    return NextResponse.json(project);
  } catch (error) {
    console.error("PATCH /api/projects/[id] error:", error);
    return NextResponse.json({ error: "Failed to update project" }, { status: 500 });
  }
}

export async function DELETE(_req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { id } = await context.params;
    if (!id) return NextResponse.json({ error: "Project id is required" }, { status: 400 });

    const project = await prisma.project.findFirst({
      where: { id, userId: user.id },
      select: {
        comments: {
          select: {
            attachments: { select: { storageProvider: true, storageKey: true, fileType: true, url: true } },
          },
        },
      },
    });
    if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    await deleteProjectChatAttachments(project.comments.flatMap((comment) => comment.attachments));
    // Found before the project and its member list go: members lose its items, and the owner's lose its name.
    const feedUserIds = await calendarFeedUserIds({ projectIds: [id] });
    const liveUserIds = await liveAudience({ projectIds: [id] });
    const deleted = await prisma.project.deleteMany({ where: { id, userId: user.id } });
    if (deleted.count === 0) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    refreshCalendarFeeds({ userIds: feedUserIds });
    notifyLive({ userIds: liveUserIds });

    return NextResponse.json({ message: "Project deleted" });
  } catch (error) {
    console.error("DELETE /api/projects/[id] error:", error);
    return NextResponse.json({ error: "Failed to delete project" }, { status: 500 });
  }
}
