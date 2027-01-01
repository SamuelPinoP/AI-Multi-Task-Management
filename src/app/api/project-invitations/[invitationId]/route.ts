import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { normalizeAuthEmail, requireApiUser } from "@/lib/auth";
import { refreshCalendarFeeds } from "@/lib/calendar-feed-store";
import { EMAIL_NOT_CONFIRMED_ERROR } from "@/lib/email-verification";
import { openToApp } from "@/lib/mobile/website-api";
import { notifyLive } from "@/lib/realtime-server";

type RouteContext = { params: Promise<{ invitationId: string }> };

export const PATCH = openToApp("project-invitations/[invitationId]", async (req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { invitationId } = await context.params;
    const body = await req.json().catch(() => ({}));
    const action = typeof body.action === "string" ? body.action.toUpperCase() : "";
    if (action !== "ACCEPT" && action !== "DECLINE") {
      return NextResponse.json({ error: "Action must be ACCEPT or DECLINE" }, { status: 400 });
    }
    // Invitations are matched by email, so answering one needs a confirmed address (#130).
    if (!user.emailVerifiedAt) return NextResponse.json({ error: EMAIL_NOT_CONFIRMED_ERROR }, { status: 403 });

    const invitation = await prisma.projectInvitation.findFirst({
      where: {
        id: invitationId,
        status: "PENDING",
        OR: [{ invitedUserId: user.id }, { invitedEmail: normalizeAuthEmail(user.email) }],
      },
      include: { project: { select: { id: true, userId: true } } },
    });

    if (!invitation) return NextResponse.json({ error: "Invitation not found" }, { status: 404 });
    if (invitation.project.userId === user.id) {
      return NextResponse.json({ error: "Project owners cannot accept their own invitations" }, { status: 400 });
    }

    if (action === "DECLINE") {
      const declined = await prisma.projectInvitation.update({
        where: { id: invitation.id },
        data: { status: "DECLINED", invitedUserId: user.id },
        select: { id: true, status: true },
      });
      // The project's managers see who is still invited.
      notifyLive({ projectIds: [invitation.projectId] });
      return NextResponse.json(declined);
    }

    const accepted = await prisma.$transaction(async (tx) => {
      const updatedInvitation = await tx.projectInvitation.update({
        where: { id: invitation.id },
        data: { status: "ACCEPTED", invitedUserId: user.id },
        select: { id: true, status: true, projectId: true },
      });

      // Adding a member with an email leaves an unlinked placeholder row for it.
      // Link that row (keeping the owner's name and assignments) instead of
      // creating a second member for the same person.
      const placeholder = await tx.projectMember.findFirst({
        where: { projectId: invitation.projectId, email: invitation.invitedEmail, userId: null },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      const linkedMember = placeholder
        ? await tx.projectMember.findUnique({
            where: { projectId_userId: { projectId: invitation.projectId, userId: user.id } },
            select: { id: true },
          })
        : null;

      if (placeholder && !linkedMember) {
        await tx.projectMember.update({
          where: { id: placeholder.id },
          data: { userId: user.id, email: normalizeAuthEmail(user.email), role: invitation.role },
        });
      } else {
        await tx.projectMember.upsert({
          where: { projectId_userId: { projectId: invitation.projectId, userId: user.id } },
          update: { email: normalizeAuthEmail(user.email), name: user.name || user.email, role: invitation.role },
          create: {
            projectId: invitation.projectId,
            userId: user.id,
            name: user.name || user.email,
            email: normalizeAuthEmail(user.email),
            role: invitation.role,
          },
        });
      }

      return updatedInvitation;
    });
    // The project's dated items join their calendar feed.
    refreshCalendarFeeds({ userIds: [user.id] });
    notifyLive({ userIds: [user.id], projectIds: [invitation.projectId] });

    return NextResponse.json(accepted);
  } catch (error) {
    console.error("PATCH /api/project-invitations/[invitationId] error:", error);
    return NextResponse.json({ error: "Failed to update invitation" }, { status: 500 });
  }
});
