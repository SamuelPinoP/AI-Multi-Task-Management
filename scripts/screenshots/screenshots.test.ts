import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_PEOPLE, demoEmails } from "./demo-workspace";
import { screenshotFileName, screenshotsDatabaseUrl } from "./screenshots-core.mjs";

test("the screenshots use their own database on the local PostgreSQL server", () => {
  assert.equal(
    screenshotsDatabaseUrl("postgresql://app:app@localhost:5432/app_test?schema=public"),
    "postgresql://app:app@localhost:5432/ai_multi_screenshots?schema=public",
  );
  assert.equal(screenshotsDatabaseUrl("postgres://me@127.0.0.1/mine"), "postgres://me@127.0.0.1/ai_multi_screenshots");
  assert.equal(screenshotsDatabaseUrl("postgresql://me@[::1]:5433/mine"), "postgresql://me@[::1]:5433/ai_multi_screenshots");
});

test("the screenshots refuse any database server but a local one, since they drop their database", () => {
  assert.throws(() => screenshotsDatabaseUrl("postgresql://app:app@db.example.com/app"), /db\.example\.com/);
  assert.throws(() => screenshotsDatabaseUrl("postgresql://app:app@db.internal:5432/app"), /on this computer/);
  assert.throws(() => screenshotsDatabaseUrl("mysql://app:app@localhost/app"), /PostgreSQL/);
  assert.throws(() => screenshotsDatabaseUrl("not a url"), /valid address/);
  assert.throws(() => screenshotsDatabaseUrl(undefined), /DATABASE_URL/);
});

test("the demo people are made up, with addresses on the reserved example.test domain", () => {
  const emails = demoEmails();
  assert.ok(emails.length >= Object.keys(DEMO_PEOPLE).length);
  for (const email of emails) assert.match(email, /^[a-z]+@example\.test$/);
});

test("each picture has its own file name", () => {
  assert.equal(screenshotFileName("home", "desktop", "dark"), "home-desktop-dark.png");
});
