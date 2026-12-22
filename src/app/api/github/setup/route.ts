import type { NextRequest } from "next/server";
import { endGithubTrip, getGithubApp, GITHUB_TRIP_COOKIE, goToGithub } from "@/lib/github-connect";
import { readGithubTrip } from "@/lib/github-connect-core";

/**
 * Where GitHub sends someone after they install the AI Multi app or change its repositories (#487), as the app's setup
 * URL. GitHub warns that the `installation_id` it adds can be forged, so it isn't read: the trip goes on to the person's
 * account, and GitHub itself then says what they can connect.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const trip = readGithubTrip(request.cookies.get(GITHUB_TRIP_COOKIE)?.value);
  const settings = getGithubApp();
  // Installed or changed on GitHub's own pages, not on the way from a project.
  if (!trip || !settings) return endGithubTrip(request.url, "installed");

  const state = searchParams.get("state");
  if (state && state !== trip.state) return endGithubTrip(request.url, "failed", trip.projectId);
  // An organization's owners decide what's installed there; everyone else can only ask them.
  if (searchParams.get("setup_action") === "request") return endGithubTrip(request.url, "requested", trip.projectId);
  return goToGithub(settings, { step: "account", projectId: trip.projectId, userId: trip.userId, installed: true }, origin);
}
