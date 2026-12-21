import { NextResponse } from "next/server";
import { requireApiUser, type AuthUser } from "@/lib/auth";
import { fetchGithubSummary, lookUpGithubRepo } from "@/lib/github";
import { getGithubChoices, getGithubInstallations, githubConnection } from "@/lib/github-connect";
import { describeGithubProblem, needsGithubReconnect, parseGithubRepo, type GithubProblem } from "@/lib/github-core";
import { accountRequiredResponse } from "@/lib/guest-limits";
import { prisma } from "@/lib/prisma";
import { getProjectAccess, isProjectOwner, type ProjectAccess } from "@/lib/project-access";
import { canConnectGithub } from "@/lib/project-roles";
import { notifyLive } from "@/lib/realtime-server";

type RouteContext = { params: Promise<{ id: string }> };
type Check = { user: AuthUser; access: ProjectAccess; projectId: string };

const GITHUB_SELECT = { githubRepo: true, githubInstallationId: true, githubRepositoryId: true } as const;

async function checkAccess(context: RouteContext): Promise<Check | { response: NextResponse }> {
  const user = await requireApiUser();
  if (!user) return { response: NextResponse.json({ error: "Authentication required" }, { status: 401 }) };
  const { id } = await context.params;
  const access = await getProjectAccess(id, user.id);
  if (!access) return { response: NextResponse.json({ error: "Project not found" }, { status: 404 }) };
  return { user, access, projectId: id };
}

const ownerOnly = () => NextResponse.json({ error: "Only the project owner can change the linked repository." }, { status: 403 });

/**
 * The project's repository with its latest open pull requests and issues: a public one linked by its name (SMART-12), or
 * one connected through the AI Multi app (#487). `{ repo: null }` when there is none.
 */
export async function GET(_req: Request, context: RouteContext) {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const project = await prisma.project.findUnique({ where: { id: check.projectId }, select: GITHUB_SELECT });
    const repo = project?.githubRepo;
    if (!project || !repo) return NextResponse.json({ repo: null });

    const connection = githubConnection(project);
    // Without the app's settings, a connected repository reads as a public link: it shows unless it's private.
    const installations = connection ? getGithubInstallations() : null;
    const result = connection && installations ? await installations.summary(connection) : await fetchGithubSummary(repo);
    if ("problem" in result) return NextResponse.json({ repo, problem: result.problem, message: describeGithubProblem(result.problem, repo) });

    const { summary } = result;
    if (connection && installations && summary.repo !== repo) {
      // Renamed on GitHub since. Only while it's still this project's repository.
      await prisma.project.updateMany({ where: { id: check.projectId, githubRepositoryId: connection.repositoryId }, data: { githubRepo: summary.repo } });
    }
    return NextResponse.json({ repo, summary });
  } catch (error) {
    console.error("GET /api/projects/[id]/github error:", error);
    return NextResponse.json({ error: "Failed to load the repository" }, { status: 500 });
  }
}

/**
 * Gives the project its repository, in place of any other: `{ repo: "owner/name" or a github.com URL }` links a public
 * one, for the owner, and `{ repositoryId }` connects one from the picker's list (#487), for the owner and admins.
 */
export async function PUT(req: Request, context: RouteContext) {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const body = (await req.json().catch(() => null)) as { repo?: unknown; repositoryId?: unknown } | null;
    return body?.repositoryId === undefined ? await link(check, body?.repo) : await connect(check, body.repositoryId);
  } catch (error) {
    console.error("PUT /api/projects/[id]/github error:", error);
    return NextResponse.json({ error: "Failed to link the repository" }, { status: 500 });
  }
}

async function link({ access, projectId }: Check, input: unknown) {
  if (!isProjectOwner(access)) return ownerOnly();
  const parsed = parseGithubRepo(input);
  if (!parsed) return NextResponse.json({ error: "Enter a repository as owner/name or paste its github.com address." }, { status: 400 });

  const lookup = await lookUpGithubRepo(parsed);
  if ("problem" in lookup && lookup.problem === "not-found") {
    return NextResponse.json({ error: describeGithubProblem("not-found", parsed) }, { status: 400 });
  }
  // GitHub busy or unreachable: link it anyway; the panel retries on its own.
  const repo = "repo" in lookup ? lookup.repo : parsed;
  await prisma.project.update({ where: { id: projectId }, data: { githubRepo: repo, githubInstallationId: null, githubRepositoryId: null } });
  notifyLive({ projectIds: [projectId] });
  return NextResponse.json({ repo, checked: "repo" in lookup });
}

async function connect({ user, access, projectId }: Check, repositoryId: unknown) {
  if (!canConnectGithub(access.accessLevel)) {
    return NextResponse.json({ error: "Only the project's owner and admins can connect GitHub." }, { status: 403 });
  }
  const accountRequired = accountRequiredResponse(user, "github");
  if (accountRequired) return accountRequired;
  const installations = getGithubInstallations();
  if (!installations) return NextResponse.json({ error: "Connecting GitHub isn't set up on this deployment." }, { status: 404 });

  // Only what GitHub said this person can open: an ID alone could name anyone's private repository.
  const choice = (await getGithubChoices(user.id))?.repositories.find(({ id }) => id === repositoryId);
  if (!choice) return NextResponse.json({ error: "Your list of repositories has expired. Get it from GitHub again.", expired: true }, { status: 409 });
  const connection = { installationId: choice.installationId, repositoryId: choice.id };
  // And only if the app still can, which its first token proves.
  const found = await installations.repository(connection);
  if ("problem" in found) {
    return NextResponse.json({ error: connectProblem(found.problem, choice.name) }, { status: needsGithubReconnect(found.problem) ? 409 : 502 });
  }

  const repo = found.repository.full_name;
  await prisma.$transaction([
    prisma.project.update({
      where: { id: projectId },
      data: { githubRepo: repo, githubInstallationId: connection.installationId, githubRepositoryId: connection.repositoryId },
    }),
    prisma.githubRepositoryList.deleteMany({ where: { userId: user.id } }),
  ]);
  notifyLive({ projectIds: [projectId] });
  return NextResponse.json({ repo });
}

function connectProblem(problem: GithubProblem, repo: string) {
  if (needsGithubReconnect(problem)) return describeGithubProblem(problem, repo);
  return problem === "rate-limited" ? "GitHub is limiting requests right now. Try again in a few minutes." : "GitHub couldn't be reached. Try again.";
}

/** Unlinks a public repository, for the owner, or disconnects one connected through the app, for the owner and admins. */
export async function DELETE(_req: Request, context: RouteContext) {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const { access, projectId } = check;
    if (!canConnectGithub(access.accessLevel)) return ownerOnly();
    const { count } = await prisma.project.updateMany({
      // An admin's request takes nothing but a connection, even if the owner links a public repository meanwhile.
      where: { id: projectId, ...(isProjectOwner(access) ? {} : { OR: [{ githubInstallationId: { not: null } }, { githubRepo: null }] }) },
      data: { githubRepo: null, githubInstallationId: null, githubRepositoryId: null },
    });
    if (count === 0) return ownerOnly();
    notifyLive({ projectIds: [projectId] });
    return NextResponse.json({ repo: null });
  } catch (error) {
    console.error("DELETE /api/projects/[id]/github error:", error);
    return NextResponse.json({ error: "Failed to unlink the repository" }, { status: 500 });
  }
}
