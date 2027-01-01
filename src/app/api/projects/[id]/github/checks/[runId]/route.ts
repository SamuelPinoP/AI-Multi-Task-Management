import { NextResponse } from "next/server";
import { requireApiUser, type ApiUser } from "@/lib/auth";
import { createCheckTask, dismissCheck } from "@/lib/github-checks";
import { guestLimitResponse } from "@/lib/guest-limits";
import { openToApp } from "@/lib/mobile/website-api";
import { canEditProjectContent, getProjectAccess } from "@/lib/project-access";
import { notifyLive } from "@/lib/realtime-server";
import { changeOrigin, runFollowUps } from "@/lib/writes";

type RouteContext = { params: Promise<{ id: string; runId: string }> };
type Check = { user: ApiUser; projectId: string; runId: string };

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });

/** A failing check's offer (#491) is for everyone who can add tasks to the project. */
async function checkAccess(context: RouteContext): Promise<Check | { response: NextResponse }> {
  const user = await requireApiUser();
  if (!user) return { response: refuse(401, "Authentication required") };
  const { id, runId } = await context.params;
  if (!canEditProjectContent(await getProjectAccess(id, user.id))) return { response: refuse(404, "Project not found") };
  return { user, projectId: id, runId };
}

/**
 * Makes the task that the project offers for the run that failed. Answers it as `POST /api/tasks` does, or with `expired`
 * when the offer is gone.
 */
export const POST = openToApp("projects/[id]/github/checks/[runId]", async (req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const { user, projectId, runId } = check;
    const guestLimit = await guestLimitResponse(user, "tasks");
    if (guestLimit) return guestLimit;
    const result = await createCheckTask(user, projectId, runId);
    if (!result.ok) return NextResponse.json({ error: result.error, expired: result.status === 409 }, { status: result.status });
    runFollowUps(user, [result.followUp], changeOrigin(req));
    return NextResponse.json(result.value, { status: 201 });
  } catch (error) {
    console.error("POST /api/projects/[id]/github/checks/[runId] error:", error);
    return refuse(500, "Couldn't create the task. Try again.");
  }
});

/** Dismisses the offer for that run, for everyone in the project and for good: only a later run that fails brings another. */
export const DELETE = openToApp("projects/[id]/github/checks/[runId]", async (_req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const { projectId, runId } = check;
    // Gone already, however it went, is what was asked for.
    if (await dismissCheck(projectId, runId)) notifyLive({ projectIds: [projectId] }, "change", {}, { phones: false });
    return NextResponse.json({ dismissed: true });
  } catch (error) {
    console.error("DELETE /api/projects/[id]/github/checks/[runId] error:", error);
    return refuse(500, "Couldn't dismiss it. Try again.");
  }
});
