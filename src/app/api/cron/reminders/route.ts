import { NextResponse } from "next/server";
import { parseAdminEmails } from "@/lib/app-admin-core";
import { sendSignupSummaryEmail } from "@/lib/email";
import { sendDueReminders } from "@/lib/notifications";
import { prisma } from "@/lib/prisma";
import { sendSignupSummary } from "@/lib/signup-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Called daily by Vercel Cron (vercel.json) at 13:00 UTC, 9 AM in New York.
// It adds "due today" and "due tomorrow" reminders to the inbox and pushes
// them (SMART-08), then emails the admins how many people signed up last week
// (#699): on Mondays, or on a later day if that didn't work. Each task and due
// date gets one reminder, and each admin one summary a week, so a repeat call
// adds nothing and the route is safe without a secret; if CRON_SECRET is set,
// it is required (Vercel sends it as a bearer token).
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Neither stops the other.
  const reminders = await sendDueReminders().catch((error: unknown) => {
    console.error("due_reminders_failed", { error: error instanceof Error ? error.message : "Unknown error" });
    return null;
  });
  if (reminders) console.log("due_reminders_done", reminders);

  const summary = await sendSignupSummary({
    db: prisma,
    adminEmails: parseAdminEmails(process.env.ADMIN_EMAILS),
    send: sendSignupSummaryEmail,
  }).catch((error: unknown) => {
    console.error("signup_summary_failed", { error: error instanceof Error ? error.message : "Unknown error" });
    return null;
  });
  if (summary) console.log("signup_summary_done", summary);

  if (!reminders) return NextResponse.json({ error: "The reminders failed." }, { status: 500 });
  // How many people signed up is for the admins only, and without a secret anyone can read this answer.
  return NextResponse.json({ ...reminders, signupSummary: summary && { sent: summary.sent, failed: summary.failed } });
}
