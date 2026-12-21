import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { getGithubChoices } from "@/lib/github-connect";
import { prisma } from "@/lib/prisma";

/**
 * What the picker lists after a trip to GitHub (#487): the repositories that both the AI Multi app and the person's own
 * GitHub account can open. `{ repositories: null }` once the list has expired or been used.
 */
export async function GET() {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const [choices, account] = await Promise.all([
      getGithubChoices(user.id),
      prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { githubUsername: true } }),
    ]);
    if (!choices) return NextResponse.json({ repositories: null });
    return NextResponse.json({
      username: account.githubUsername,
      repositories: choices.repositories.map(({ id, name, private: isPrivate }) => ({ id, name, private: isPrivate })),
      truncated: choices.truncated,
    });
  } catch (error) {
    console.error("GET /api/github/repositories error:", error);
    return NextResponse.json({ error: "Couldn't load your repositories. Try again." }, { status: 500 });
  }
}
