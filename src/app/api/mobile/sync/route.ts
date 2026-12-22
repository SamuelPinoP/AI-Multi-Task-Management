// The Android app's sync (#688): one request sends the phone's changes and reads the next page of what changed on
// AI Multi. The contract is the app's (SamuelPinoP/Multi, ARCHITECTURE.md "The API"); the work is in
// src/lib/mobile/sync-server.ts.
import { after } from "next/server";
import { refreshCalendarFeeds } from "@/lib/calendar-feed-store";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { SYNC_MAX_BODY_BYTES, parseSyncRequest } from "@/lib/mobile/sync-core";
import { notifyAssigned, runSync } from "@/lib/mobile/sync-server";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { notifyLive } from "@/lib/realtime-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A push message to the person's other phones may wait up to PHONE_PUSH_WINDOW_MS after the response (#689).
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

function problem(status: number, error: string) {
  return Response.json({ error }, { status, headers: NO_STORE });
}

export async function POST(request: Request) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  const { caller } = access;

  for (const rule of [RATE_LIMITS.mobileSyncUser, RATE_LIMITS.mobileSyncDay]) {
    const limit = await consumeRateLimit(rule, caller.userId);
    if (!limit.allowed) return rateLimitedResponse("syncs", limit);
  }

  if (Number(request.headers.get("content-length") ?? 0) > SYNC_MAX_BODY_BYTES) return problem(413, "The request is too big.");
  const text = await request.text();
  if (Buffer.byteLength(text) > SYNC_MAX_BODY_BYTES) return problem(413, "The request is too big.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return problem(400, "The request isn't JSON.");
  }
  const parsed = parseSyncRequest(body);
  if (!parsed.ok) return problem(400, parsed.error);

  try {
    const outcome = await runSync({ caller, request: parsed.request });
    if (!outcome.ok) return problem(outcome.status, outcome.error);
    refreshCalendarFeeds(outcome.feeds);
    // The person's other phones sync too (#689); this one has what it sent.
    notifyLive(outcome.live, "change", {}, { phone: caller.grantId });
    if (outcome.assigned.length) after(() => notifyAssigned(outcome.assigned, caller.actor));
    return Response.json(outcome.answer, { headers: NO_STORE });
  } catch (error) {
    console.error("mobile_sync_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    return problem(500, "The sync failed. Try again later.");
  }
}
