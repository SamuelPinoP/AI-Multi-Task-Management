import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { EmailDeliveryResult } from "./email";
import { lastFullWeek, sendSignupSummary } from "./signup-summary";

type Args = Parameters<typeof sendSignupSummary>[0];
type Row = { weekStart: Date; recipient: string };

const admins = new Set(["ada@example.com", "bo@example.com"]);
/** Monday, when the daily call sends the summary of December 14 to 20. */
const monday = new Date("2026-12-21T13:00:00Z");
const weekStart = new Date("2026-12-14T00:00:00Z");

const account = (createdAt: string, isGuest = false) => ({ createdAt: new Date(createdAt), isGuest });

/** The two tables a summary uses: accounts are counted the way it asks, and a week has one row for each address. */
function fakeDb(accounts: ReturnType<typeof account>[]) {
  const rows = new Set<string>();
  const key = (row: Row) => `${row.weekStart.toISOString()} ${row.recipient}`;
  const db = {
    user: {
      count: async ({ where }: { where: { isGuest: boolean; createdAt: { gte: Date; lt: Date } } }) =>
        accounts.filter(
          ({ isGuest, createdAt }) => isGuest === where.isGuest && createdAt >= where.createdAt.gte && createdAt < where.createdAt.lt,
        ).length,
    },
    signupSummary: {
      createMany: async ({ data }: { data: Row[] }) => {
        const added = data.filter((row) => !rows.has(key(row)));
        for (const row of added) rows.add(key(row));
        return { count: added.length };
      },
      deleteMany: async ({ where }: { where: Row }) => ({ count: Number(rows.delete(key(where))) }),
    },
  } as unknown as Args["db"];
  return { db, rows };
}

/** Records each email it's asked to send. `status` decides how one ends; "sent" unless given. */
function outbox(status: (to: string) => EmailDeliveryResult["status"] = () => "sent") {
  const emails: Parameters<Args["send"]>[0][] = [];
  const send: Args["send"] = async (email) => {
    emails.push(email);
    return { status: status(email.to), message: "" };
  };
  return { emails, send };
}

const muteWarnings = (t: TestContext) => t.mock.method(console, "warn", () => undefined);

test("the last full week runs from Monday to Monday, 00:00 UTC", () => {
  const week = (now: string) => {
    const { start, end } = lastFullWeek(new Date(now));
    return [start.toISOString(), end.toISOString()];
  };
  // The same week from Monday to the last moment of Sunday.
  const december14 = ["2026-12-14T00:00:00.000Z", "2026-12-21T00:00:00.000Z"];
  assert.deepEqual(week("2026-12-21T00:00:00.000Z"), december14);
  for (let day = 21; day <= 27; day += 1) assert.deepEqual(week(`2026-12-${day}T13:00:00Z`), december14, `December ${day}`);
  assert.deepEqual(week("2026-12-27T23:59:59.999Z"), december14);

  assert.deepEqual(week("2026-12-20T23:59:59.999Z"), ["2026-12-07T00:00:00.000Z", "2026-12-14T00:00:00.000Z"]);
  assert.deepEqual(week("2027-01-04T13:00:00Z"), ["2026-12-28T00:00:00.000Z", "2027-01-04T00:00:00.000Z"], "across the new year");
});

test("a week without sign-ups sends nothing; guests and other weeks don't count", async () => {
  const { db, rows } = fakeDb([
    account("2026-12-13T23:59:59.999Z"),
    account("2026-12-21T00:00:00Z"),
    account("2026-12-16T10:00:00Z", true),
  ]);
  const { emails, send } = outbox();
  assert.deepEqual(await sendSignupSummary({ db, adminEmails: admins, send, now: monday }), {
    week: "2026-12-14",
    signups: 0,
    sent: 0,
    alreadySent: 0,
    failed: 0,
  });
  assert.deepEqual(emails, []);
  assert.equal(rows.size, 0);
});

test("each admin gets one email with the number of accounts made that week", async () => {
  const one = [account("2026-12-14T00:00:00Z")];
  const many = [...one, account("2026-12-17T09:30:00Z"), account("2026-12-20T23:59:59.999Z")];
  const others = [account("2026-12-13T23:59:59.999Z"), account("2026-12-21T00:00:00Z"), account("2026-12-15T08:00:00Z", true)];
  for (const accounts of [one, many]) {
    const { db } = fakeDb([...accounts, ...others]);
    const { emails, send } = outbox();
    const signups = accounts.length;
    assert.deepEqual(await sendSignupSummary({ db, adminEmails: admins, send, now: monday }), {
      week: "2026-12-14",
      signups,
      sent: 2,
      alreadySent: 0,
      failed: 0,
    });
    assert.deepEqual(emails, [
      { to: "ada@example.com", signups, weekStart },
      { to: "bo@example.com", signups, weekStart },
    ]);
  }
});

test("another call, the same day or later that week, sends nothing more; the next week has its own", async () => {
  const { db } = fakeDb([account("2026-12-15T08:00:00Z"), account("2026-12-22T08:00:00Z")]);
  const { emails, send } = outbox();
  const call = (now: Date) => sendSignupSummary({ db, adminEmails: admins, send, now });

  // Two at once, as when Vercel delivers a cron event twice.
  await Promise.all([call(monday), call(monday)]);
  assert.equal(emails.length, 2);
  for (let day = 21; day <= 27; day += 1) {
    const { sent, alreadySent } = await call(new Date(`2026-12-${day}T13:00:00Z`));
    assert.deepEqual({ sent, alreadySent }, { sent: 0, alreadySent: 2 }, `December ${day}`);
  }
  assert.equal(emails.length, 2);

  const next = await call(new Date("2026-12-28T13:00:00Z"));
  assert.deepEqual({ week: next.week, sent: next.sent }, { week: "2026-12-21", sent: 2 });
  assert.equal(emails.length, 4);
});

test("an email that failed is tried again on the next call, without sending the others twice", async (t) => {
  const { db } = fakeDb([account("2026-12-15T08:00:00Z")]);
  const call = async (send: Args["send"], day: number) => {
    const { sent, alreadySent, failed } = await sendSignupSummary({ db, adminEmails: admins, send, now: new Date(`2026-12-${day}T13:00:00Z`) });
    return { sent, alreadySent, failed };
  };

  const refused = outbox((to) => (to === "bo@example.com" ? "failed" : "sent"));
  assert.deepEqual(await call(refused.send, 21), { sent: 1, alreadySent: 0, failed: 1 });

  // An error counts as failed too.
  const warnings = muteWarnings(t);
  assert.deepEqual(await call(async () => Promise.reject(new Error("no connection")), 22), { sent: 0, alreadySent: 1, failed: 1 });
  assert.deepEqual(warnings.mock.calls.map((each) => each.arguments), [["signup_summary_email_failed", { error: "no connection" }]]);

  const working = outbox();
  assert.deepEqual(await call(working.send, 23), { sent: 1, alreadySent: 1, failed: 0 });
  assert.deepEqual(working.emails.map(({ to }) => to), ["bo@example.com"]);
  assert.deepEqual(await call(working.send, 24), { sent: 0, alreadySent: 2, failed: 0 });
});

test("a database error for one address doesn't stop the other's email, or undo a summary already sent", async (t) => {
  muteWarnings(t);
  const { db, rows } = fakeDb([account("2026-12-15T08:00:00Z")]);
  const { emails, send } = outbox();
  await sendSignupSummary({ db, adminEmails: new Set(["ada@example.com"]), send, now: monday });

  const { createMany } = db.signupSummary;
  db.signupSummary.createMany = (async (args: { data: Row[] }) => {
    if (args.data[0].recipient === "ada@example.com") throw new Error("connection lost");
    return createMany(args);
  }) as unknown as typeof createMany;
  const { sent, failed } = await sendSignupSummary({ db, adminEmails: admins, send, now: monday });
  assert.deepEqual({ sent, failed }, { sent: 1, failed: 1 });
  assert.deepEqual(emails.map(({ to }) => to), ["ada@example.com", "bo@example.com"]);
  assert.equal(rows.size, 2);
});

test("with email off nothing counts as sent, so the summary goes out once it's on", async () => {
  const { db, rows } = fakeDb([account("2026-12-15T08:00:00Z")]);
  const off = await sendSignupSummary({ db, adminEmails: admins, send: outbox(() => "disabled").send, now: monday });
  assert.deepEqual(off, { week: "2026-12-14", signups: 1, sent: 0, alreadySent: 0, failed: 0 });
  assert.equal(rows.size, 0);

  const { emails, send } = outbox();
  assert.equal((await sendSignupSummary({ db, adminEmails: admins, send, now: new Date("2026-12-22T13:00:00Z") })).sent, 2);
  assert.equal(emails.length, 2);
});

test("without an admin address nothing is sent", async () => {
  const { db } = fakeDb([account("2026-12-15T08:00:00Z")]);
  const { emails, send } = outbox();
  const { signups, sent } = await sendSignupSummary({ db, adminEmails: new Set(), send, now: monday });
  assert.deepEqual({ signups, sent }, { signups: 1, sent: 0 });
  assert.deepEqual(emails, []);
});
