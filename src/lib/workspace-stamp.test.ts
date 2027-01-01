import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ATTACHMENT_PARENTS } from "./attachments/core";
import { refreshesOnEveryReturn, STAMP_SKIPPED, STAMP_TABLES } from "./workspace-stamp-core";

// A page someone comes back to refreshes only when the workspace stamp changed. A table the stamp doesn't read
// would never trigger that refresh, so every table has to be read by it or skipped with a reason.

const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
const models = [...schema.matchAll(/^model (\w+) \{/gm)].map((match) => match[1]);
const stampQuery = readFileSync(path.join(process.cwd(), "src", "lib", "workspace-stamp.ts"), "utf8");

test("every table is either read by the workspace stamp or skipped with a reason", () => {
  assert.ok(models.length > 20, "the schema's models were found");
  const covered = new Set<string>(STAMP_TABLES);
  for (const model of models) {
    assert.ok(covered.has(model) !== Object.hasOwn(STAMP_SKIPPED, model), `${model}: add it to STAMP_TABLES (and the query) or to STAMP_SKIPPED with a reason`);
  }
  for (const name of [...covered, ...Object.keys(STAMP_SKIPPED)]) assert.ok(models.includes(name), `${name} is no table of the schema`);
  for (const [name, reason] of Object.entries(STAMP_SKIPPED)) assert.ok(reason.trim().length > 10, `${name} needs a reason`);
});

test("the stamp's query reads every table it lists", () => {
  for (const table of STAMP_TABLES) assert.ok(stampQuery.includes(`FROM "${table}"`), `the query doesn't read "${table}"`);
});

test("a file attached to any kind of item moves the stamp", () => {
  for (const kind of ATTACHMENT_PARENTS) assert.match(stampQuery, new RegExp(`FROM "Attachment" WHERE .*"${kind}Id" IN`), `the query doesn't read the files on a ${kind}`);
});

test("pinning a message moves the stamp, though it leaves the message's time alone", () => {
  const pinnable = [...schema.matchAll(/^model (\w+) \{([^}]*)\}/gm)].filter(([, , fields]) => /^\s+pinned\s+Boolean/m.test(fields)).map(([, name]) => name);
  assert.deepEqual(pinnable, ["ProjectComment", "DirectMessage"]);
  for (const table of pinnable) assert.ok(stampQuery.includes(`count(*) FILTER (WHERE "pinned"), max("updatedAt") FROM "${table}"`), `the query doesn't count what's pinned in "${table}"`);
});

test("only the pages that show every account's data refresh on each return", () => {
  assert.equal(refreshesOnEveryReturn("/usage"), true);
  assert.equal(refreshesOnEveryReturn("/users"), true);
  assert.equal(refreshesOnEveryReturn("/users/abc"), true);
  for (const pathname of ["/", "/tasks", "/usage-notes", "/usersettings", "/projects/users"]) assert.equal(refreshesOnEveryReturn(pathname), false, pathname);
});
