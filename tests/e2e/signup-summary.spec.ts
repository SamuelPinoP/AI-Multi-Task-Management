import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { lastFullWeek, sendSignupSummary } from "../../src/lib/signup-summary";
import { queryDatabase, signUpAndLogIn } from "./helpers";

// #699: once a week, instead of at every sign-up, each address in ADMIN_EMAILS gets one email with how many
// people signed up. The e2e server sends no email, so the first test gives the summary an outbox of its own.
// Its words and weeks are covered in src/lib/email-templates.test.ts and signup-summary.test.ts.

const DAY_MS = 24 * 60 * 60 * 1000;

test("calls at the same moment send each admin one summary, and a failed one is tried again", async () => {
  // A week long ago, so the only accounts in it are this test's. January 5, 1970 was a Monday.
  const weekStart = new Date(Date.UTC(1970, 0, 5) + randomInt(1500) * 7 * DAY_MS);
  const during = (day: number) => new Date(weekStart.getTime() + day * DAY_MS);
  const run = randomUUID().slice(0, 8);
  const [ada, bo] = ["ada", "bo"].map((name) => `${name}-${run}@example.test`);
  // Imported here, not at the top: the smoke tests of a preview load every spec without a generated Prisma client.
  const [{ PrismaClient }, { PrismaPg }] = await Promise.all([import("@prisma/client"), import("@prisma/adapter-pg")]);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const account = (name: string, createdAt: Date, isGuest = false) => ({ email: `e2e-summary-${run}-${name}@example.test`, createdAt, isGuest });

  const emails: string[] = [];
  const call = (day: number, refused?: string) =>
    sendSignupSummary({
      db,
      adminEmails: new Set([ada, bo]),
      now: during(day),
      send: async ({ to, signups }) => {
        emails.push(`${to}: ${signups}`);
        return { status: to === refused ? "failed" : "sent", message: "" };
      },
    });

  try {
    await db.user.createMany({
      data: [
        account("first-moment", weekStart),
        account("last-moment", new Date(during(7).getTime() - 1)),
        account("guest", during(3), true),
        account("week-before", new Date(weekStart.getTime() - 1)),
        account("week-after", during(7)),
      ],
    });

    // Monday: the mail server refuses Bo's.
    expect(await call(7, bo)).toMatchObject({ signups: 2, sent: 1, failed: 1 });
    expect(emails.splice(0).sort()).toEqual([`${ada}: 2`, `${bo}: 2`]);

    // Tuesday: ten calls at once, as from several servers. Bo gets the one email that's missing.
    const calls = await Promise.all(Array.from({ length: 10 }, () => call(8)));
    expect(emails.splice(0)).toEqual([`${bo}: 2`]);
    expect(calls.map(({ sent }) => sent).sort()).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);

    // The next week has one sign-up, and an email of its own.
    await Promise.all(Array.from({ length: 10 }, () => call(14)));
    expect(emails.splice(0).sort()).toEqual([`${ada}: 1`, `${bo}: 1`]);
  } finally {
    await db.user.deleteMany({ where: { email: { startsWith: `e2e-summary-${run}-` } } });
    await db.signupSummary.deleteMany({ where: { recipient: { in: [ada, bo] } } });
    await db.$disconnect();
  }
});

test("with email off, signing up works and the daily call marks no summary as sent", async ({ page }) => {
  const { email } = await signUpAndLogIn(page, "Signed up last week", { confirmEmail: false });
  const { start } = lastFullWeek(new Date());
  // The columns hold UTC without a zone, so the time goes in as text (pg would send a Date in this computer's zone).
  await queryDatabase(`UPDATE "User" SET "createdAt" = $2 WHERE email = $1`, [email, new Date(start.getTime() + DAY_MS).toISOString()]);

  const response = await page.request.get("/api/cron/reminders");
  expect(response.status(), await response.text()).toBe(200);
  // Anyone may be able to read this answer, so it doesn't say how many people signed up.
  expect(await response.json()).toEqual({
    dueTasks: expect.any(Number),
    notified: expect.any(Number),
    signupSummary: { sent: 0, failed: 0 },
  });
  // Other tests call the route too, and their rows last as long as their call.
  await expect
    .poll(async () => (await queryDatabase(`SELECT recipient FROM "SignupSummary" WHERE "weekStart" = $1`, [start.toISOString()])).rows)
    .toEqual([]);
});
