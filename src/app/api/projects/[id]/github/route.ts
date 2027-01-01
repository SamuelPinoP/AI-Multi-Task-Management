import { NextResponse } from "next/server";
import { requireApiUser, type ApiUser } from "@/lib/auth";
import { fetchGithubSummary, lookUpGithubRepo } from "@/lib/github";
import { getGithubChoices, getGithubInstallations, githubConnection } from "@/lib/github-connect";
import { describeGithubFailure, describeGithubProblem, needsGithubReconnect, parseGithubRepo } from "@/lib/github-core";
import { setIssueSync, setProjectRepository, syncGithubAfter } from "@/lib/github-sync";
import { accountRequiredResponse } from "@/lib/guest-limits";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { getProjectAccess, isProjectOwner, type ProjectAccess } from "@/lib/project-access";
import { canConnectGithub } from "@/lib/project-roles";
import { notifyLive } from "@/lib/realtime-server";

type RouteContext = { params: Promise<{ id: string }> };
type Check = { user: ApiUser; access: ProjectAccess; projectId: string };

const GITHUB_SELECT = { githubRepo: true, githubInstallationId: true, githubRepositoryId: true, githubDefaultBranch: true } as const;

async function checkAccess(context: RouteContext): Promise<Check | { response: NextResponse }> {
  const user = await requireApiUser();
  if (!user) return { response: NextResponse.json({ error: "Authentication required" }, { status: 401 }) };
  const { id } = await context.params;
  const access = await getProjectAccess(id, user.id);
  if (!access) return { response: NextResponse.json({ error: "Project not found" }, { status: 404 }) };
  return { user, access, projectId: id };
}

const ownerOnly = () => NextResponse.json({ error: "Only the project owner can change the linked repository." }, { status: 403 });

/** Changing the repository also takes its links off the project's tasks, which can be many, and so can the tasks that stop following its issues. */
const CHANGE_TRANSACTION = { maxWait: 10_000, timeout: 15_000 };

/**
 * The project's repository with its latest open pull requests and issues: a public one linked by its name (SMART-12), or
 * one connected through the AI Multi app (#487), with when its tasks last synced (#283). `{ repo: null }` when there is none.
 */
export const GET = openToApp("projects/[id]/github", async (_req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const project = await prisma.project.findUnique({ where: { id: check.projectId }, select: GITHUB_SELECT });
    const repo = project?.githubRepo;
    if (!project || !repo) return NextResponse.json({ repo: null });

    const connection = githubConnection(project);
    // Without the app's settings, a connected repository reads as a public link: it shows unless it's private.
    const installations = connection ? getGithubInstallations() : null;
    const result = connection && installations ? await installations.summary(connection) : { ...(await fetchGithubSummary(repo)), defaultBranch: null };
    // Read last: opening the page may have set off a sync, which is done by now if GitHub was quick.
    const synced = connection && installations ? await prisma.project.findUnique({ where: { id: check.projectId }, select: { githubSyncedAt: true } }) : null;
    const syncedAt = synced?.githubSyncedAt ?? null;
    if ("problem" in result) return NextResponse.json({ repo, syncedAt, problem: result.problem, message: describeGithubProblem(result.problem, repo) });

    const { summary, defaultBranch } = result;
    if (connection && installations && (summary.repo !== repo || defaultBranch !== project.githubDefaultBranch)) {
      // Renamed on GitHub since, or with another default branch, whose checks the next sync reads (#491). Only while it's
      // still this project's repository.
      await prisma.project.updateMany({
        where: { id: check.projectId, githubRepositoryId: connection.repositoryId },
        data: { githubRepo: summary.repo, githubDefaultBranch: defaultBranch },
      });
    }
    return NextResponse.json({ repo, syncedAt, summary });
  } catch (error) {
    console.error("GET /api/projects/[id]/github error:", error);
    return NextResponse.json({ error: "Failed to load the repository" }, { status: 500 });
  }
});

/**
 * Gives the project its repository, in place of any other: `{ repo: "owner/name" or a github.com URL }` links a public
 * one, for the owner, and `{ repositoryId }` connects one from the picker's list (#487), for the owner and admins.
 */
export const PUT = openToApp("projects/[id]/github", async (req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const body = (await req.json().catch(() => null)) as { repo?: unknown; repositoryId?: unknown } | null;
    return body?.repositoryId === undefined ? await link(check, body?.repo) : await connect(check, body.repositoryId);
  } catch (error) {
    console.error("PUT /api/projects/[id]/github error:", error);
    return NextResponse.json({ error: "Failed to link the repository" }, { status: 500 });
  }
});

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
  const linked = { githubRepo: repo, githubInstallationId: null, githubRepositoryId: null, githubDefaultBranch: null };
  await prisma.$transaction((tx) => setProjectRepository(tx, projectId, linked), CHANGE_TRANSACTION);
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
    return NextResponse.json({ error: describeGithubFailure(found.problem, choice.name) }, { status: needsGithubReconnect(found.problem) ? 409 : 502 });
  }

  const repo = found.repository.full_name;
  await prisma.$transaction(async (tx) => {
    await setProjectRepository(tx, projectId, {
      githubRepo: repo,
      githubInstallationId: connection.installationId,
      githubRepositoryId: connection.repositoryId,
      githubDefaultBranch: found.repository.default_branch,
    });
    await tx.githubRepositoryList.deleteMany({ where: { userId: user.id } });
  }, CHANGE_TRANSACTION);
  notifyLive({ projectIds: [projectId] });
  // The first sync links the tasks that recent pull requests name (#283).
  await syncGithubAfter({ userId: user.id, projectId });
  return NextResponse.json({ repo });
}

/**
 * The project's three switches, for the owner and admins: `{ syncIssues }`, whether issues opened from now on become tasks
 * that follow them (#488); and for pull requests (#283), `{ startOnOpen }`, whether an open one moves a To do task to In
 * progress, and `{ finishOnMerge }`, whether merging one that fixes a task moves it to Done.
 */
export const PATCH = openToApp("projects/[id]/github", async (req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const { access, projectId } = check;
    if (!canConnectGithub(access.accessLevel)) {
      return NextResponse.json({ error: "Only the project's owner and admins can change this." }, { status: 403 });
    }
    const body = (await req.json().catch(() => null)) as { startOnOpen?: unknown; finishOnMerge?: unknown; syncIssues?: unknown } | null;
    const { startOnOpen, finishOnMerge, syncIssues } = body ?? {};
    if (![startOnOpen, finishOnMerge, syncIssues].some((value) => typeof value === "boolean")) {
      return NextResponse.json({ error: "Choose whether the switch is on or off." }, { status: 400 });
    }
    const project = await prisma.$transaction(async (tx) => {
      if (typeof syncIssues === "boolean" && !(await setIssueSync(tx, projectId, syncIssues))) return null;
      return tx.project.update({
        where: { id: projectId },
        data: {
          githubStartOnOpen: typeof startOnOpen === "boolean" ? startOnOpen : undefined,
          githubFinishOnMerge: typeof finishOnMerge === "boolean" ? finishOnMerge : undefined,
        },
        select: { githubStartOnOpen: true, githubFinishOnMerge: true, githubIssuesSince: true },
      });
    }, CHANGE_TRANSACTION);
    if (!project) return NextResponse.json({ error: "This project isn't connected to GitHub any more." }, { status: 409 });
    notifyLive({ projectIds: [projectId] }, "change", {}, { phones: false });
    return NextResponse.json({ startOnOpen: project.githubStartOnOpen, finishOnMerge: project.githubFinishOnMerge, syncIssues: project.githubIssuesSince !== null });
  } catch (error) {
    console.error("PATCH /api/projects/[id]/github error:", error);
    return NextResponse.json({ error: "Failed to save the setting" }, { status: 500 });
  }
});

/** Unlinks a public repository, for the owner, or disconnects one connected through the app, for the owner and admins. */
export const DELETE = openToApp("projects/[id]/github", async (_req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const { access, projectId } = check;
    if (!canConnectGithub(access.accessLevel)) return ownerOnly();
    const none = { githubRepo: null, githubInstallationId: null, githubRepositoryId: null, githubDefaultBranch: null };
    // An admin's request takes nothing but a connection, even if the owner links a public repository meanwhile.
    const connected = isProjectOwner(access) ? {} : { githubInstallationId: { not: null } };
    if (!(await prisma.$transaction((tx) => setProjectRepository(tx, projectId, none, connected), CHANGE_TRANSACTION))) return ownerOnly();
    notifyLive({ projectIds: [projectId] });
    return NextResponse.json({ repo: null });
  } catch (error) {
    console.error("DELETE /api/projects/[id]/github error:", error);
    return NextResponse.json({ error: "Failed to unlink the repository" }, { status: 500 });
  }
});
