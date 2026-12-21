import type { PrismaClient } from "@prisma/client";
import type { EmailDeliveryResult } from "@/lib/email";

const DAY_MS = 24 * 60 * 60 * 1000;

type SummaryDb = Pick<PrismaClient, "user" | "signupSummary">;
type SendSummary = (summary: { to: string; signups: number; weekStart: Date }) => Promise<EmailDeliveryResult>;
type Outcome = EmailDeliveryResult["status"] | "already-sent";

export type SignupSummaryResult = {
  /** The Monday the week started on, such as "2026-12-14". */
  week: string;
  /** Accounts made that week. */
  signups: number;
  /** Admin addresses the summary went to in this call. */
  sent: number;
  /** Admin addresses that already had it from an earlier call. */
  alreadySent: number;
  /** Admin addresses it couldn't be sent to; the next call tries them again. */
  failed: number;
};

/** The last full week before `now`: from a Monday, 00:00 UTC, up to but not including the next Monday, 00:00 UTC. */
export function lastFullWeek(now: Date) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const end = today - ((now.getUTCDay() + 6) % 7) * DAY_MS;
  return { start: new Date(end - 7 * DAY_MS), end: new Date(end) };
}

/**
 * Emails each admin address how many people signed up in the last full week (#699), Monday to Sunday in UTC.
 * Every account counts, an admin's own too; guest workspaces don't, and a week without sign-ups sends nothing.
 *
 * It's called every day, so the summary goes out on Monday, and an email that failed is tried again the next
 * day: without one, "nobody signed up" and "the email didn't go out" would look the same. However often it's
 * called, each address gets a week's summary once.
 */
export async function sendSignupSummary({
  db,
  adminEmails,
  send,
  now = new Date(),
}: {
  db: SummaryDb;
  adminEmails: ReadonlySet<string>;
  send: SendSummary;
  now?: Date;
}): Promise<SignupSummaryResult> {
  const { start, end } = lastFullWeek(now);
  const signups = await db.user.count({ where: { isGuest: false, createdAt: { gte: start, lt: end } } });
  const outcomes = await Promise.all(
    (signups > 0 ? [...adminEmails] : []).map((to) =>
      // One address's trouble doesn't stop the others.
      sendOnce({ db, send, to, signups, weekStart: start }).catch((error: unknown) => {
        console.warn("signup_summary_email_failed", { error: error instanceof Error ? error.message : "Unknown error" });
        return "failed" as const;
      }),
    ),
  );
  const total = (outcome: Outcome) => outcomes.filter((each) => each === outcome).length;
  return {
    week: start.toISOString().slice(0, 10),
    signups,
    sent: total("sent"),
    alreadySent: total("already-sent"),
    failed: total("failed"),
  };
}

/** Sends one address the week's summary, unless an earlier call did. */
async function sendOnce({
  db,
  send,
  to,
  signups,
  weekStart,
}: {
  db: SummaryDb;
  send: SendSummary;
  to: string;
  signups: number;
  weekStart: Date;
}): Promise<Outcome> {
  // The row goes in before the email goes out. Its key is unique, so of two calls at the same moment only one adds it.
  const { count } = await db.signupSummary.createMany({ data: [{ weekStart, recipient: to }], skipDuplicates: true });
  if (count === 0) return "already-sent";

  let status: EmailDeliveryResult["status"] = "failed";
  try {
    ({ status } = await send({ to, signups, weekStart }));
  } finally {
    // It didn't go out, or email is off here: a later call may send it.
    if (status !== "sent") await db.signupSummary.deleteMany({ where: { weekStart, recipient: to } });
  }
  return status;
}
