import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";
import { mintAccessToken } from "../../src/lib/mcp/access-token";
import { queryDatabase, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";

// The Android app's sync (#688): the requests the phone sends (SamuelPinoP/Multi, SyncServer.kt) against the
// local server, with a token this test mints and a grant put in by hand, as sign-in stores them; oauth.spec.ts
// connects the way the app does. Changes on the web side go through the app's own API, as a person makes them.

/** The e2e server's signing secret (scripts/run-playwright-e2e.mjs, playwright.config.ts). A test value. */
const MCP_TOKEN_SECRET = "e2e-mcp-token-secret-not-a-real-secret";
const UTC_NOW = `(now() AT TIME ZONE 'utc')`;

type Fields = Record<string, unknown>;
type Item = { kind: string; id: string; version: string | null; updatedAt: string; deletedAt: string | null; fields: Fields | null };
type Result = { kind: string; id: string; status: string; version?: string; fields?: Fields; item?: Item; reason?: string };
type Answer = { account: string; time: string; results: Result[]; items: Item[]; cursor: string; more: boolean; push: boolean };
type Change = { kind: string; id: string; version: string | null; deletedAt: string | null; fields: Fields };
type Phone = { userId: string; token: string; request: APIRequestContext };

async function json<T = { id: string }>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.url()}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/** The server's own address, which a token names: the one in its 401 challenge for AI apps. */
async function serverOrigin(request: APIRequestContext) {
  const response = await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/list" }, maxRedirects: 0 });
  const metadata = /resource_metadata="([^"]+)"/.exec(response.headers()["www-authenticate"] ?? "")?.[1];
  expect(metadata, "the challenge names the server").toBeTruthy();
  return new URL(metadata!).origin;
}

/** A phone connected to the account signed in on `page`, as Allow on the consent page leaves it. */
async function connectPhone(page: Page, request: APIRequestContext, scopes = ["read", "write"]): Promise<Phone> {
  const userId = await sessionUserId(page.context());
  // One grant per app and account: each phone here is an app of its own.
  const grantId = `e2e-phone-${randomUUID().slice(0, 8)}`;
  const clientId = `e2e-phone-client-${randomUUID().slice(0, 8)}`;
  await queryDatabase(
    `INSERT INTO "McpGrant" (id, "userId", "clientId", "clientName", scopes, "createdAt") VALUES ($1, $2, $3, 'Multi for Android', $4::text[], ${UTC_NOW})`,
    [grantId, userId, clientId, scopes],
  );
  const resource = `${await serverOrigin(request)}/api/mobile`;
  return { userId, request, token: mintAccessToken({ userId, grantId, clientId, scopes, resource }, { secret: MCP_TOKEN_SECRET }) };
}

function post(phone: Phone, body: { account?: string | null; cursor?: string | null; changes?: Change[] }) {
  return phone.request.post("/api/mobile/sync", {
    headers: { authorization: `Bearer ${phone.token}` },
    data: { account: phone.userId, cursor: null, changes: [], ...body },
  });
}

async function sync(phone: Phone, body: { account?: string | null; cursor?: string | null; changes?: Change[] }) {
  const response = await post(phone, body);
  expect(response.status(), await response.text()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  return (await response.json()) as Answer;
}

/** Reads pages until there are no more, as the phone does: the latest of each item, and the cursor to keep. */
async function readAll(phone: Phone, cursor: string | null) {
  const items = new Map<string, Item>();
  let pages = 0;
  for (;;) {
    const answer = await sync(phone, { cursor });
    pages += 1;
    expect(answer.account).toBe(phone.userId);
    expect(answer.push).toBe(false);
    for (const item of answer.items) items.set(`${item.kind}:${item.id}`, item);
    if (answer.more) expect(answer.cursor, "a page with more after it moves the cursor").not.toBe(cursor);
    cursor = answer.cursor;
    if (!answer.more) return { items, cursor, pages };
    expect(pages).toBeLessThan(20);
  }
}

const change = (kind: string, id: string, version: string | null, fields: Fields, deletedAt: string | null = null): Change => ({ kind, id, version, deletedAt, fields });

test("a phone reads everything in pages, then what changed on AI Multi: edits, a deleted label off its task, and items gone for good", async ({ page, request }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Phone reader");
  const web = page.request;
  const phone = await connectPhone(page, request);

  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Trip") } }));
  const label = await json(await web.post("/api/labels", { data: { name: "Packing", projectId: project.id } }));
  const task = await json(await web.post("/api/tasks", { data: { title: "Pack the car", projectId: project.id, labelIds: [label.id], dueDate: "2026-12-24" } }));
  const subtask = await json(await web.post("/api/tasks", { data: { title: "Find the keys", parentId: task.id } }));
  const note = await json(await web.post("/api/notes", { data: { title: "Route", content: "Coast road" } }));
  const event = await json(await web.post("/api/events", { data: { title: "Ferry", startDate: "2026-12-26", startTime: "08:30", endTime: "10:00" } }));
  // More notes than fit on one page, written an hour ago: a cursor reads the last half minute again, for changes
  // still on their way, and these are older.
  const prefix = `e2e-bulk-${randomUUID().slice(0, 8)}`;
  await queryDatabase(
    `INSERT INTO "Note" (id, title, "userId", "createdAt", "updatedAt")
     SELECT $1 || '-' || n, 'Bulk ' || n, $2, ${UTC_NOW} - interval '1 hour', ${UTC_NOW} - interval '1 hour' FROM generate_series(1, 520) AS n`,
    [prefix, phone.userId],
  );

  const first = await readAll(phone, null);
  expect(first.pages).toBeGreaterThan(1);
  expect([...first.items.keys()].filter((key) => key.startsWith(`note:${prefix}`))).toHaveLength(520);
  expect(first.items.get(`project:${project.id}`)?.fields).toMatchObject({ status: "ACTIVE", priority: "NONE" });
  expect(first.items.get(`label:${label.id}`)?.fields).toMatchObject({ name: "Packing", projectId: project.id });
  expect(first.items.get(`task:${task.id}`)?.fields).toMatchObject({ title: "Pack the car", status: "TODO", dueDate: "2026-12-24", projectId: project.id, labelIds: [label.id] });
  expect(first.items.get(`note:${note.id}`)?.fields).toMatchObject({ title: "Route", content: "Coast road" });
  expect(first.items.get(`event:${event.id}`)?.fields).toEqual({ title: "Ferry", description: null, location: null, date: "2026-12-26", startTime: "08:30", endDate: null, repeats: "NONE" });
  expect(first.items.has(`task:${subtask.id}`), "subtasks don't sync").toBe(false);
  for (const item of first.items.values()) expect(item.version).toMatch(/^[A-Za-z0-9_-]{22}$/);

  // On AI Multi: the task is renamed, its label deleted, a note trashed and then deleted for good.
  await json(
    await web.patch(`/api/tasks/${task.id}`, {
      data: { title: "Pack the van", status: "TODO", priority: "NONE", recurrence: "NONE", dueDate: "2026-12-24", description: "", projectId: project.id, labelIds: [label.id] },
    }),
  );
  await json(await web.delete(`/api/labels/${label.id}`));
  await json(await web.delete(`/api/notes/${note.id}`));
  const trashed = await readAll(phone, first.cursor);
  expect(trashed.items.get(`note:${note.id}`)?.deletedAt, "the trash syncs").toBeTruthy();
  await json(await web.delete("/api/trash"));

  const second = await readAll(phone, trashed.cursor);
  expect(second.items.get(`task:${task.id}`)?.fields).toMatchObject({ title: "Pack the van", labelIds: [] });
  expect(second.items.get(`label:${label.id}`)).toMatchObject({ fields: null, version: null });
  expect(second.items.get(`note:${note.id}`)).toMatchObject({ fields: null });
  // Not everything again: the notes nobody changed stay behind the cursor.
  expect([...second.items.keys()].filter((key) => key.startsWith(`note:${prefix}`))).toHaveLength(0);
});

test("the phone's first upload makes each item once, in the trash too; sending it again is a conflict, and versions decide", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Phone uploader");
  const web = page.request;
  const phone = await connectPhone(page, request);
  const errands = await json<{ id: string; name: string }>(await web.post("/api/labels", { data: { name: "Errands" } }));

  const ids = { project: randomUUID(), label: randomUUID(), clash: randomUUID(), task: randomUUID(), note: randomUUID(), event: randomUUID() };
  const upload = [
    change("project", ids.project, null, { name: " Garden ", description: null, color: "#65a30d", status: "ACTIVE", priority: "HIGH", createdAt: "2026-01-02T03:04:05.000Z" }),
    change("label", ids.label, null, { name: "Outside", color: "#65a30d", projectId: ids.project, createdAt: "2026-01-02T03:04:05.000Z" }),
    change("label", ids.clash, null, { name: "errands", color: "#2563eb", projectId: null }),
    change("task", ids.task, null, { title: "Plant tulips", description: null, status: "TODO", completedAt: null, priority: "LOW", dueDate: "2027-03-01", projectId: ids.project, labelIds: [ids.label, ids.clash] }),
    change("note", ids.note, null, { title: "Old list", content: "Milk" }, "2026-12-01T10:00:00.000Z"),
    change("event", ids.event, null, { title: "Seed swap", description: null, location: "Library", date: "2027-02-14" }),
    change("task", randomUUID(), "an-old-version", { title: "Deleted on AI Multi" }),
    change("label", randomUUID(), null, {}, "2026-12-01T10:00:00.000Z"),
  ];
  const first = await sync(phone, { account: null, changes: upload });
  expect(first.results.map((result) => result.status)).toEqual(["saved", "saved", "refused", "saved", "saved", "saved", "gone", "gone"]);
  const [project, label, clash, task, note, event] = first.results;
  expect(project.fields).toEqual({ name: "Garden" });
  expect(label.fields).toBeUndefined();
  expect(clash).toMatchObject({ reason: "“Errands” already exists.", item: { kind: "label", id: errands.id, fields: { name: "Errands" } } });
  expect(task.fields).toEqual({ labelIds: [ids.label] });
  expect(first.items.map((item) => item.id), "what the phone just sent doesn't come back").not.toEqual(expect.arrayContaining([ids.task]));
  expect(first.items.find((item) => item.id === errands.id)).toBeTruthy();

  const { rows } = await queryDatabase<{ title: string; projectId: string; dueDate: Date; created: string; via: string; activities: string }>(
    `SELECT t.title, t."projectId", to_char(t."dueDate", 'YYYY-MM-DD') AS "dueDate", to_char(p."createdAt", 'YYYY-MM-DD') AS created,
            (SELECT via FROM "TaskEvent" WHERE "taskId" = t.id AND kind = 'CREATED') AS via,
            (SELECT count(*)::text FROM "Activity" WHERE "entityId" IN ($1, $2)) AS activities
       FROM "Task" t JOIN "Project" p ON p.id = t."projectId" WHERE t.id = $1`,
    [ids.task, ids.project],
  );
  expect(rows).toEqual([{ title: "Plant tulips", projectId: ids.project, dueDate: "2027-03-01", created: "2026-01-02", via: "Multi for Android", activities: "0" }]);
  const trash = await json<{ id: string }[] | { items: { id: string }[] }>(await web.get("/api/trash"));
  expect(JSON.stringify(trash)).toContain(ids.note);
  const tasks = await json<{ id: string; labels: { label: { name: string } }[] }[]>(await web.get("/api/tasks"));
  expect(tasks.find((row) => row.id === ids.task)?.labels.map((row) => row.label.name)).toEqual(["Outside"]);
  const { rows: events } = await queryDatabase<{ startTime: Date; hasStartTime: boolean }>(`SELECT "startTime", "hasStartTime" FROM "Event" WHERE id = $1`, [ids.event]);
  expect(events[0]).toMatchObject({ hasStartTime: false });

  // Sent again, as after an answer that never arrived: nothing is made twice.
  const again = await sync(phone, { changes: upload });
  expect(again.results.map((result) => result.status)).toEqual(["conflict", "conflict", "refused", "conflict", "conflict", "conflict", "gone", "gone"]);
  expect(again.results[3].item).toMatchObject({ id: ids.task, version: task.version, fields: { title: "Plant tulips" } });
  const { rows: counts } = await queryDatabase<{ n: string }>(`SELECT count(*)::text AS n FROM "Task" WHERE id = $1`, [ids.task]);
  expect(counts[0].n).toBe("1");

  // A change saves only on the version it was made to.
  const renamed = await sync(phone, { cursor: again.cursor, changes: [change("task", ids.task, task.version!, { title: "Plant tulips and daffodils", status: "DONE" })] });
  expect(renamed.results[0]).toMatchObject({ status: "saved" });
  expect(renamed.results[0].version).not.toBe(task.version);
  const late = await sync(phone, { cursor: renamed.cursor, changes: [change("task", ids.task, task.version!, { priority: "URGENT" })] });
  expect(late.results[0]).toMatchObject({ status: "conflict", item: { version: renamed.results[0].version, fields: { title: "Plant tulips and daffodils", status: "DONE" } } });
  expect((late.results[0].item?.fields as Fields).completedAt).toBeTruthy();

  // Out of the trash, and the event a day later at the same times.
  const moved = await sync(phone, {
    changes: [change("note", ids.note, note.version!, { content: "Milk, eggs" }, null), change("event", ids.event, event.version!, { date: "2027-02-15", startTime: "10:00" })],
  });
  expect(moved.results.map((result) => [result.status, result.fields])).toEqual([
    ["saved", undefined],
    ["saved", { startTime: null }],
  ]);
  const { rows: after } = await queryDatabase<{ deletedAt: Date | null; day: string }>(
    `SELECT n."deletedAt", (SELECT to_char("startTime", 'YYYY-MM-DD HH24:MI') FROM "Event" WHERE id = $2) AS day FROM "Note" n WHERE n.id = $1`,
    [ids.note, ids.event],
  );
  expect(after[0]).toEqual({ deletedAt: null, day: "2027-02-15 00:00" });

  // Deleting the project deletes its labels, and its task stays, without a project.
  const deleted = await sync(phone, { changes: [change("project", ids.project, again.results[0].item!.version, {}, "2026-12-20T10:00:00.000Z")] });
  expect(deleted.results[0]).toMatchObject({ status: "saved", version: "gone" });
  const { rows: left } = await queryDatabase<{ projects: string; labels: string; task: string | null }>(
    `SELECT (SELECT count(*)::text FROM "Project" WHERE id = $1) AS projects, (SELECT count(*)::text FROM "Label" WHERE id = $2) AS labels,
            (SELECT "projectId" FROM "Task" WHERE id = $3) AS task`,
    [ids.project, ids.label, ids.task],
  );
  expect(left[0]).toEqual({ projects: "0", labels: "0", task: null });
  // What it could open changed, so the phone reads everything again.
  expect((await post(phone, { cursor: deleted.cursor })).status()).toBe(410);
});

test("a member's phone syncs a shared project and its tasks but not its name, and reads everything again once removed", async ({ browser, page, request }) => {
  test.setTimeout(120_000);
  const owner = await signUpAndLogIn(page, "Phone owner");
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  const member = await signUpAndLogIn(memberPage, "Phone member");
  const project = await json(await page.request.post("/api/projects", { data: { name: uniqueName("Shared") } }));
  await json(await page.request.post(`/api/projects/${project.id}/invitations`, { data: { email: member.email, role: "EDITOR" } }));
  const invitations = await json<{ id: string; project: { id: string } }[]>(await memberPage.request.get("/api/project-invitations"));
  await json(await memberPage.request.patch(`/api/project-invitations/${invitations.find((item) => item.project.id === project.id)!.id}`, { data: { action: "ACCEPT" } }));
  const shared = await json(await page.request.post("/api/tasks", { data: { title: "Book the venue", projectId: project.id } }));
  const own = await json(await page.request.post("/api/tasks", { data: { title: "Owner's own task" } }));

  const phone = await connectPhone(memberPage, request);
  const read = await readAll(phone, null);
  const sharedProject = read.items.get(`project:${project.id}`)!;
  const sharedTask = read.items.get(`task:${shared.id}`)!;
  expect(sharedProject.fields).toMatchObject({ status: "ACTIVE" });
  expect(sharedTask.fields).toMatchObject({ title: "Book the venue", projectId: project.id });
  expect(read.items.has(`task:${own.id}`), "another person's own task stays theirs").toBe(false);

  const answer = await sync(phone, {
    cursor: read.cursor,
    changes: [
      change("project", project.id, sharedProject.version, { name: "Renamed by a member" }),
      change("task", shared.id, sharedTask.version, { title: "Book the venue for May" }),
    ],
  });
  expect(answer.results).toMatchObject([
    { status: "refused", reason: "Only the project's owner can change its name, description, color or status." },
    { status: "saved" },
  ]);
  const priority = await sync(phone, { cursor: answer.cursor, changes: [change("project", project.id, sharedProject.version, { priority: "HIGH" })] });
  expect(priority.results[0].status).toBe("saved");
  const deleting = await sync(phone, { cursor: priority.cursor, changes: [change("project", project.id, priority.results[0].version!, {}, "2026-12-20T10:00:00.000Z")] });
  expect(deleting.results[0]).toMatchObject({ status: "refused", reason: "Only the project's owner can delete it." });

  // Another account's phone, an app allowed only to read, and a cursor that isn't one.
  expect(await (await post(phone, { account: "someone-else" })).json()).toEqual({ error: "other_account" });
  expect((await post(phone, { account: "someone-else" })).status()).toBe(409);
  const reader = await connectPhone(memberPage, request, ["read"]);
  const readOnly = await sync(reader, { changes: [change("task", shared.id, sharedTask.version, { title: "x" })] });
  expect(readOnly.results[0]).toMatchObject({ status: "refused" });
  expect(readOnly.results[0].reason).toContain("only read");
  expect((await post(phone, { cursor: "1.not-a-cursor" })).status()).toBe(410);

  // Removed from the project, the member's phone reads everything again, without it.
  const details = await json<{ members: { id: string; user: { email: string } | null }[] }>(await page.request.get(`/api/projects/${project.id}`));
  const memberRow = details.members.find((row) => row.user?.email === member.email)!;
  await json(await page.request.delete(`/api/projects/${project.id}/members/${memberRow.id}`));
  const removed = await post(phone, { cursor: deleting.cursor });
  expect(removed.status()).toBe(410);
  expect(await removed.json()).toEqual({ error: "cursor_expired" });
  const again = await readAll(phone, null);
  expect(again.items.has(`project:${project.id}`)).toBe(false);
  expect(again.items.has(`task:${shared.id}`)).toBe(false);
  expect(owner.email).toBeTruthy();
  await memberContext.close();
});

test("without a token for the app's API, sync answers 401; a request it can't read answers 400", async ({ page, request }) => {
  const unsigned = await request.post("/api/mobile/sync", { data: { cursor: null } });
  expect(unsigned.status()).toBe(401);
  await signUpAndLogIn(page, "Phone checks");
  const phone = await connectPhone(page, request);
  const bad = await phone.request.post("/api/mobile/sync", { headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" }, data: "{" });
  expect(bad.status()).toBe(400);
  const tooMany = await post(phone, { changes: Array.from({ length: 101 }, () => change("task", randomUUID(), null, { title: "x" })) });
  expect(tooMany.status()).toBe(400);
  expect((await request.get("/api/mobile/sync")).status()).toBe(405);
});

test("the database records what a row's updatedAt can't show, whatever code makes the change, and nothing for a deleted account's own items", async () => {
  // The triggers of prisma/migrations/20261220120000_add_sync_records, driven with SQL: a broken one would fail the
  // app's own writes. {name} is a row's ID; records read back as "kind item person project".
  const prefix = `e2e-sync-${randomUUID().slice(0, 8)}-`;
  const sql = (text: string) => queryDatabase(text.replace(/\{(\w+)\}/g, (_, name: string) => `'${prefix}${name}'`));
  const records = async () => {
    const { rows } = await queryDatabase<{ kind: string; itemId: string; userId: string | null; projectId: string | null; seconds: number }>(
      `DELETE FROM "SyncRecord" WHERE "itemId" LIKE $1 RETURNING kind, "itemId", "userId", "projectId", abs(extract(epoch FROM at - ${UTC_NOW}))::float AS seconds`,
      [`${prefix}%`],
    );
    for (const row of rows) expect(row.seconds, "dated now, in UTC").toBeLessThan(60);
    return rows.map((row) => [row.kind, row.itemId, row.userId, row.projectId].map((value) => value?.replace(prefix, "") ?? "-").join(" ")).sort();
  };
  const step = async (text: string, expected: string[]) => {
    await sql(text);
    expect(await records(), text).toEqual([...expected].sort());
  };

  await step(
    `INSERT INTO "User" (id, email, "updatedAt") SELECT '${prefix}' || n, '${prefix}' || n || '@example.test', ${UTC_NOW} FROM unnest(ARRAY['a', 'b', 'c', 'd']) AS n;
     INSERT INTO "Project" (id, name, "userId", "updatedAt") VALUES ({P}, 'P', {a}, ${UTC_NOW}), ({Q}, 'Q', {d}, ${UTC_NOW}), ({PC}, 'PC', {c}, ${UTC_NOW});
     INSERT INTO "Label" (id, name, color, "userId", "projectId", "updatedAt") VALUES ({la}, 'mine', '#2563eb', {a}, NULL, ${UTC_NOW}),
       ({lp}, 'ours', '#2563eb', NULL, {P}, ${UTC_NOW}), ({lc}, 'mine', '#2563eb', {c}, NULL, ${UTC_NOW}), ({lpc}, 'ours', '#2563eb', NULL, {PC}, ${UTC_NOW});
     INSERT INTO "Task" (id, title, "userId", "projectId", "parentId", "updatedAt") VALUES ({t1}, 't1', {a}, {P}, NULL, ${UTC_NOW}),
       ({s1}, 's1', {a}, {P}, {t1}, ${UTC_NOW}), ({t2}, 't2', {b}, {P}, NULL, ${UTC_NOW}), ({tc}, 'tc', {c}, {PC}, NULL, ${UTC_NOW}),
       ({sc}, 'sc', {c}, {PC}, {tc}, ${UTC_NOW}), ({td}, 'td', {d}, {PC}, NULL, ${UTC_NOW});
     INSERT INTO "Note" (id, title, "userId", "projectId", "updatedAt") VALUES ({n1}, 'n1', {a}, {P}, ${UTC_NOW}), ({nc}, 'nc', {c}, {PC}, ${UTC_NOW});
     INSERT INTO "Event" (id, title, "startTime", "userId", "projectId", "updatedAt") VALUES ({e1}, 'e1', ${UTC_NOW}, {a}, {P}, ${UTC_NOW}),
       ({ec}, 'ec', ${UTC_NOW}, {c}, {PC}, ${UTC_NOW});`,
    [],
  );
  await step(
    `INSERT INTO "ProjectMember" (id, "projectId", "userId", name, "updatedAt") VALUES ({m1}, {P}, {b}, 'b', ${UTC_NOW}), ({m2}, {PC}, {d}, 'd', ${UTC_NOW})`,
    ["access P b -", "access PC d -"],
  );
  await step(
    `INSERT INTO "TaskLabel" ("taskId", "labelId") VALUES ({t1}, {la}), ({t1}, {lp}), ({s1}, {lp}), ({tc}, {lc}), ({tc}, {lpc}), ({sc}, {lc}), ({td}, {lpc})`,
    ["task t1 a P", "task tc c PC", "task td d PC"],
  );
  await step(`DELETE FROM "Label" WHERE id = {lp}`, ["label lp - P", "task t1 a P"]);
  await step(`UPDATE "Task" SET "projectId" = NULL WHERE id IN ({t1}, {s1})`, ["task t1 a P"]);
  await step(`UPDATE "Task" SET title = 't1 again', "updatedAt" = ${UTC_NOW} WHERE id = {t1}`, []);
  await step(`DELETE FROM "Project" WHERE id = {P}`, ["access P a -", "access P b -", "event e1 a P", "note n1 a P", "task t2 b P"]);
  await step(
    `DELETE FROM "Note" WHERE id = {n1}; DELETE FROM "Task" WHERE id = {t1}; DELETE FROM "Event" WHERE id = {e1}; DELETE FROM "Label" WHERE id = {la}`,
    ["event e1 a -", "label la a -", "note n1 a -", "task t1 a -"],
  );

  // An account deleted with a project someone else is in: that person's records, and none for its own items,
  // which nobody could read. Which cascade runs first decides the project on d's label record, so not that.
  await sql(`DELETE FROM "User" WHERE id = {c}`);
  const deleted = await records();
  expect(deleted).toEqual(expect.arrayContaining(["access PC d -", "task td d PC"]));
  expect(deleted.filter((record) => !record.startsWith("task td d "))).toEqual(["access PC d -"]);

  await step(`UPDATE "Project" SET "userId" = {a} WHERE id = {Q}`, ["access Q a -", "access Q d -"]);
  await step(`INSERT INTO "ProjectMember" (id, "projectId", name, "updatedAt") VALUES ({m3}, {Q}, 'invited', ${UTC_NOW})`, []);
  await step(`UPDATE "ProjectMember" SET "userId" = {b} WHERE id = {m3}`, ["access Q b -"]);
  await step(`DELETE FROM "User" WHERE id = {b}`, []);
  await sql(`DELETE FROM "User" WHERE id IN ({a}, {d})`);
  await records();
});
