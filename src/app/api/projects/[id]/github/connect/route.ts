import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { getGithubApp, goToGithub } from "@/lib/github-connect";
import { accountRequiredResponse } from "@/lib/guest-limits";
import { getProjectAccess } from "@/lib/project-access";
import { canConnectGithub } from "@/lib/project-roles";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Connect, Reconnect and the picker's "Choose repositories on GitHub" (#487): answers `{ url }`, the page to open on
 * GitHub. `{ step: "install" }` goes to the app's repositories instead of the person's account. Owners and admins.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id } = await context.params;
    const access = await getProjectAccess(id, user.id);
    if (!access) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    if (!canConnectGithub(access.accessLevel)) {
      return NextResponse.json({ error: "Only the project's owner and admins can connect GitHub." }, { status: 403 });
    }
    const accountRequired = accountRequiredResponse(user, "github");
    if (accountRequired) return accountRequired;
    const settings = getGithubApp();
    if (!settings) return NextResponse.json({ error: "Connecting GitHub isn't set up on this deployment." }, { status: 404 });

    const body = (await request.json().catch(() => null)) as { step?: unknown } | null;
    const step = body?.step === "install" ? "install" : "account";
    return goToGithub(settings, { step, projectId: id, userId: user.id, installed: false }, new URL(request.url).origin, (url) => NextResponse.json({ url }));
  } catch (error) {
    console.error("POST /api/projects/[id]/github/connect error:", error);
    return NextResponse.json({ error: "Couldn't open GitHub. Try again." }, { status: 500 });
  }
}
