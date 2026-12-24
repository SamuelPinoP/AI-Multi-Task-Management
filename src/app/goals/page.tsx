import { GoalsPage } from "@/components/goals/goals-page";
import { requirePageUser } from "@/lib/auth";
import { loadGoalsWeek, resolveWeek } from "@/lib/goals";
import { toWallClock } from "@/lib/user-time";
import { getUserTimeZone } from "@/lib/user-time-server";
import { asSent } from "@/lib/workspace-lists";

type GoalsRouteProps = { searchParams: Promise<{ week?: string | string[] }> };

/** Goals and the weekly review (SMART-04): this week's, or the one `?week=2026-W43` names. */
export default async function GoalsRoute({ searchParams }: GoalsRouteProps) {
  const user = await requirePageUser();
  const { week } = await searchParams;
  const timeZone = await getUserTimeZone();
  const loadedAt = new Date().toISOString();
  const goals = await loadGoalsWeek(user.id, resolveWeek(typeof week === "string" ? week : null, toWallClock(timeZone)), timeZone);
  return <GoalsPage week={asSent(goals)} loadedAt={loadedAt} />;
}
