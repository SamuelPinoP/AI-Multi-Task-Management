import "server-only";

// Opens a route of the website's API to the Android app (#786), wired to the database and to live updates. The list of
// routes and the checks are in website-api-core.ts.
import { answerWebsiteRequest, type AppRoute } from "@/lib/mobile/website-api-core";
import { prisma } from "@/lib/prisma";
import { notifyLive } from "@/lib/realtime-server";

/** The person's pages only: the route itself tells everyone else its change concerns, and the phones that sync it. */
function tellOwnPages(userId: string) {
  notifyLive({ userIds: [userId] }, "change", {}, { fromPhone: true, phones: false });
}

/**
 * A route's handler that the Android app may use too, with its token: `export const POST = openToApp("tasks/[id]/comments",
 * async (req: Request, context: RouteContext) => { … })`. `route` is its folder in src/app/api, which has to be on the list
 * (APP_ROUTES). In the handler, requireApiUser() answers with the person whose phone it is.
 */
export function openToApp<Rest extends unknown[]>(route: AppRoute, handler: (request: Request, ...rest: Rest) => Promise<Response>) {
  return (request: Request, ...rest: Rest) => answerWebsiteRequest(route, request, () => handler(request, ...rest), { env: process.env, db: prisma, tellOwnPages });
}
