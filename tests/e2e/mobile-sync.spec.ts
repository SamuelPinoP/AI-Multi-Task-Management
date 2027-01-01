import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import { connectedProject, sync as syncGithub } from "./github-projects";
import { addEditor, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";
import { connectPhone, type Phone } from "./phone";
import { realtimeStubPort } from "./realtime-stub";

// The Android app's sync (#688): the requests the phone sends (SamuelPinoP/Multi, SyncServer.kt) against the
// local server, with a token this test mints and a grant put in by hand, as sign-in stores them (./phone.ts);
// oauth.spec.ts connects the way the app does. Changes on the web side go through the app's own API, as a person
// makes them.

const UTC_NOW = `(now() AT TIME ZONE 'utc')`;

type Fields = Record<string, unknown>;
type Item = { kind: string; id: string; version: string | null; updatedAt: string; deletedAt: string | null; fields: Fields | null };
type Result = { kind: string; id: string; status: string; version?: string; fields?: Fields; item?: Item; reason?: string };
type Answer = { account: string; time: string; results: Result[]; items: Item[]; cursor: string; more: boolean; push: boolean; knows?: string[] };
type Change = { kind: string; id: string; version: string | null; deletedAt: string | null; fields: Fields };
type Body = { account?: string | null; cursor?: string | null; changes?: Change[]; knows?: string[] };

/** What a version of the app that knows subtasks and assignees (#742) says in every sync. The others say nothing. */
const KNOWS = ["subtasks", "assignees"];
/** And one that knows the rest of a task (#787). */
const KNOWS_DETAILS = [...KNOWS, "taskDetails"];

async function json<T = { id: string }>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.url()}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

function post(phone: Phone, body: Body) {
  return phone.request.post("/api/mobile/sync", {
    headers: { authorization: `Bearer ${phone.token}` },
    data: { account: phone.userId, cursor: null, changes: [], ...body },
  });
}

async function sync(phone: Phone, body: Body) {
  const response = await post(phone, body);
  expect(response.status(), await response.text()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  return (await response.json()) as Answer;
}

/** Reads pages until there are no more, as the phone does: the latest of each item, and the cursor to keep. */
async function readAll(phone: Phone, cursor: string | null, knows?: string[]) {
  const items = new Map<string, Item>();
  let pages = 0;
  for (;;) {
    const answer = await sync(phone, { cursor, knows });
    pages += 1;
    expect(answer.account).toBe(phone.userId);
    // A phone that sent no address gets no push messages (#689, mobile-push.spec.ts).
    expect(answer.push).toBe(false);
    // The app keeps to itself what an answer doesn't say AI Multi knows too (#754). One that names nothing hears nothing of it.
    if (knows) expect(answer.knows).toEqual(knows);
    else expect(answer).not.toHaveProperty("knows");
    for (const item of answer.items) items.set(`${item.kind}:${item.id}`, item);
    if (answer.more) expect(answer.cursor, "a page with more after it moves the cursor").not.toBe(cursor);
    cursor = answer.cursor;
    if (!answer.more) return { items, cursor, pages };
    expect(pages).toBeLessThan(20);
  }
}

const change = (kind: string, id: string, version: string | null, fields: Fields, deletedAt: string | null = null): Change => ({ kind, id, version, deletedAt, fields });

/** Moves items to the Trash on AI Multi and empties it, which deletes them for good. */
async function deleteForGood(web: APIRequestContext, ...paths: string[]) {
  for (const path of paths) await json(await web.delete(`/api/${path}`));
  await json(await web.delete("/api/trash"));
}

/** Dates a person's tasks, and the records of them, an hour back. A cursor reads the last half minute again, so a task that comes after this comes because something about it changed. */
async function anHourAgo(userId: string) {
  await queryDatabase(`UPDATE "Task" SET "updatedAt" = "updatedAt" - interval '1 hour' WHERE "userId" = $1`, [userId]);
  await queryDatabase(`UPDATE "SyncRecord" SET at = at - interval '1 hour' WHERE "userId" = $1`, [userId]);
}

/** What the database has of a task, with what blocks it. */
async function storedTask(id: string) {
  const { rows } = await queryDatabase<Fields>(
    `SELECT title, status::text, recurrence::text, number, "projectId", "sectionId", "goalId", "noteId", to_char("completedAt", 'YYYY-MM-DD HH24:MI') AS "completedAt",
            ARRAY(SELECT "blockedById" FROM "TaskDependency" WHERE "taskId" = t.id ORDER BY 1) AS "blockedBy"
       FROM "Task" t WHERE id = $1`,
    [id],
  );
  return rows[0];
}

/** SQL that makes changes the way any code could, and the records the sync triggers write for them. {name} in it is a row's ID of the test's own; records read back as "kind item person project". */
function syncRecords() {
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
  return { prefix, sql, records, step };
}

/** How many of the person's browsers hear of changes at once (#496), from the live-updates Worker's stand-in (./realtime-stub.ts). */
async function openSockets(userId: string) {
  const response = await fetch(`http://127.0.0.1:${realtimeStubPort()}/test/sockets?user=${userId}`);
  return ((await response.json()) as { open: number }).open;
}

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
  expect(first.items.has(`task:${subtask.id}`), "subtasks don't sync with an app that doesn't say it knows them").toBe(false);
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
  expect(rows).toEqual([{ title: "Plant tulips", projectId: ids.project, dueDate: "2027-03-01", created: "2026-01-02", via: "AI Multi for Android", activities: "0" }]);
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

test("an app that says it knows subtasks and assignees gets them, with each project's people by name; one that doesn't gets what it always got", async ({ browser, page, request }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Phone planner");
  const web = page.request;
  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Wedding") } }));
  const helperPage = await addEditor(browser, page, project.id, "Phone helper");
  // Someone without an account, added under an email address, which AI Multi shows and the phone never gets.
  const { member: guest } = await json<{ member: { id: string } }>(await web.post(`/api/projects/${project.id}/members`, { data: { name: "kim@example.test", role: "EDITOR" } }));
  const { members } = await json<{ members: { id: string; name: string }[] }>(await web.get(`/api/projects/${project.id}`));
  const helper = members.find((member) => member.id !== guest.id)!;
  const label = await json(await web.post("/api/labels", { data: { name: "Music", projectId: project.id } }));
  const task = await json(await web.post("/api/tasks", { data: { title: "Book the band", projectId: project.id, assigneeId: helper.id } }));
  const subtask = await json(await web.post("/api/tasks", { data: { title: "Ask for a quote", parentId: task.id, assigneeId: guest.id, labelIds: [label.id] } }));
  const [projectKey, taskKey, subtaskKey] = [`project:${project.id}`, `task:${task.id}`, `task:${subtask.id}`];

  // Released versions of the app say nothing: every field is one they know, and there is no sign of the others.
  const older = await connectPhone(page, request);
  const olderFirst = await readAll(older, null);
  expect(Object.keys(olderFirst.items.get(projectKey)!.fields!)).toEqual(["name", "description", "color", "status", "priority", "createdAt"]);
  expect(Object.keys(olderFirst.items.get(taskKey)!.fields!)).toEqual(["title", "description", "status", "completedAt", "priority", "dueDate", "projectId", "labelIds", "createdAt"]);
  expect(olderFirst.items.has(subtaskKey)).toBe(false);

  const newer = await connectPhone(page, request);
  const first = await readAll(newer, null, KNOWS);
  expect(first.items.get(projectKey)?.fields?.members).toEqual([
    { id: helper.id, name: helper.name },
    { id: guest.id, name: "kim" },
  ]);
  expect(first.items.get(taskKey)?.fields).toMatchObject({ title: "Book the band", parentId: null, assigneeId: helper.id });
  expect(first.items.get(subtaskKey)?.fields).toMatchObject({ title: "Ask for a quote", projectId: project.id, parentId: task.id, assigneeId: guest.id, labelIds: [label.id] });
  const keys = [...first.items.keys()];
  expect(keys.indexOf(taskKey), "a parent comes before its subtasks").toBeLessThan(keys.indexOf(subtaskKey));
  expect(JSON.stringify([...first.items.values()]), "nobody's email address").not.toContain("@");

  // An app that was updated has a cursor from before it knew them, and one that went back to an older version the other
  // way round: both read everything again.
  for (const [phone, body] of [
    [older, { cursor: olderFirst.cursor, knows: KNOWS }],
    [newer, { cursor: first.cursor }],
    [newer, { cursor: first.cursor, knows: ["subtasks"] }],
  ] as const) {
    const response = await post(phone, body as Body);
    expect(response.status()).toBe(410);
    expect(await response.json()).toEqual({ error: "cursor_expired" });
  }

  // AI Multi names the ones it knows, and says nothing when it knows none of them.
  expect((await sync(await connectPhone(page, request), { knows: ["sections", "assignees"] })).knows).toEqual(["assignees"]);
  expect(await sync(await connectPhone(page, request), { knows: ["sections"] })).not.toHaveProperty("knows");

  // On AI Multi: the subtask's label is deleted, and the helper is removed from the project, so nobody has the task.
  await json(await web.delete(`/api/labels/${label.id}`));
  await json(await web.delete(`/api/projects/${project.id}/members/${helper.id}`));
  const second = await readAll(newer, first.cursor, KNOWS);
  expect(second.items.get(projectKey)?.fields?.members).toEqual([{ id: guest.id, name: "kim" }]);
  expect(second.items.get(taskKey)?.fields).toMatchObject({ assigneeId: null });
  expect(second.items.get(subtaskKey)?.fields).toMatchObject({ assigneeId: guest.id, labelIds: [] });
  const olderSecond = await readAll(older, olderFirst.cursor);
  for (const key of [projectKey, taskKey]) {
    expect(olderSecond.items.get(key)?.version ?? olderFirst.items.get(key)!.version, "nothing it knows changed").toBe(olderFirst.items.get(key)!.version);
  }
  expect(olderSecond.items.has(subtaskKey)).toBe(false);

  // The Trash takes the parent alone, as on the web. Deleted for good, it takes its subtasks along.
  await json(await web.delete(`/api/tasks/${task.id}`));
  const trashed = await readAll(newer, second.cursor, KNOWS);
  expect(trashed.items.get(taskKey)?.deletedAt).toBeTruthy();
  expect(trashed.items.get(subtaskKey) ?? second.items.get(subtaskKey)).toMatchObject({ deletedAt: null, fields: { parentId: task.id } });
  await json(await web.delete("/api/trash"));
  const gone = await readAll(newer, trashed.cursor, KNOWS);
  for (const key of [taskKey, subtaskKey]) expect(gone.items.get(key)).toMatchObject({ version: null, fields: null });
  const olderGone = await readAll(older, olderSecond.cursor);
  expect(olderGone.items.get(taskKey)).toMatchObject({ version: null, fields: null });
  expect(olderGone.items.has(subtaskKey)).toBe(false);
  await helperPage.context().close();
});

test("a phone that got assignees before AI Multi said it knows them looks at its tasks again, and un-assigns none (#754)", async ({ browser, page, request }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Phone from before");
  const web = page.request;
  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Picnic") } }));
  const helperPage = await addEditor(browser, page, project.id, "Picnic helper");
  const { members } = await json<{ members: { id: string }[] }>(await web.get(`/api/projects/${project.id}`));
  const [helper] = members;
  const make = async (title: string, more: Fields = {}) => (await json(await web.post("/api/tasks", { data: { title, projectId: project.id, ...more } }))).id;
  const salad = await make("Make a salad", { assigneeId: helper.id, description: "With olives" });
  const games = await make("Bring games");
  const cards = await make("Find the cards", { parentId: games, assigneeId: helper.id });
  const plates = await make("Buy plates", { assigneeId: helper.id });
  await json(await web.delete(`/api/tasks/${plates}`));
  // Tasks nobody can be assigned to: one in no project, and one in a project with nobody else in it.
  await make("Water the plants", { projectId: null });
  await make("Mow the lawn", { projectId: (await json(await web.post("/api/projects", { data: { name: uniqueName("Garden") } }))).id });

  const phone = await connectPhone(page, request);
  const read = await readAll(phone, null, KNOWS);
  // The cursor it would have from before. AI Multi sent it assignees by then without saying that it knows them, so the
  // app has them in its copy of a task and not on the task itself: its next change to the task would un-assign it.
  const before = `1.${read.cursor.slice(2)}`;
  const first = await sync(phone, { cursor: before, knows: KNOWS, changes: [change("task", salad, read.items.get(`task:${salad}`)!.version, { status: "DONE" })] });
  expect(first.results).toEqual([{ kind: "task", id: salad, status: "saved", version: expect.any(String), fields: { completedAt: expect.any(String) } }]);
  expect(first.knows).toEqual(KNOWS);

  // Each task someone can be assigned to comes as if nobody were, under a version it doesn't have.
  expect(first.items.map((item) => item.id).sort()).toEqual([salad, games, cards, plates].sort());
  expect(first.items.at(-1)?.id, "a subtask comes after its parent").toBe(cards);
  for (const item of first.items) {
    expect(item.fields).toMatchObject({ title: expect.any(String), projectId: project.id, assigneeId: null });
    expect(item.fields, "its text would only make the answer longer").not.toHaveProperty("description");
    expect(item.version).not.toBe(read.items.get(`task:${item.id}`)!.version);
  }
  expect(first.items.find((item) => item.id === salad)?.fields).toMatchObject({ status: "DONE", parentId: null });
  expect(first.items.at(-1)?.fields).toMatchObject({ parentId: games });
  expect(first.items.find((item) => item.id === plates)?.deletedAt).toBeTruthy();

  // Then it reads everything again, with who has each task.
  expect(first.more).toBe(true);
  const again = await readAll(phone, first.cursor, KNOWS);
  expect([...again.items.keys()].sort()).toEqual([...read.items.keys()].sort());
  for (const [id, assigneeId] of [[salad, helper.id], [games, null], [cards, helper.id], [plates, helper.id]] as const) {
    const item = again.items.get(`task:${id}`)!;
    expect(item.fields).toMatchObject({ assigneeId });
    expect(item.version, "another version, so the phone takes it").not.toBe(first.items.find((sent) => sent.id === id)!.version);
  }
  expect(again.items.get(`task:${salad}`)?.fields).toMatchObject({ description: "With olives", status: "DONE" });

  // What the person assigned on the phone meanwhile goes up after a conflict, which has the task's own version.
  const { version } = first.items.find((item) => item.id === games)!;
  const between = await sync(phone, { cursor: again.cursor, knows: KNOWS, changes: [change("task", games, version, { assigneeId: helper.id })] });
  expect(between.results[0]).toMatchObject({ status: "conflict", item: again.items.get(`task:${games}`)! });
  const given = await sync(phone, { cursor: between.cursor, knows: KNOWS, changes: [change("task", games, between.results[0].item!.version, { assigneeId: helper.id })] });
  expect(given.results[0].status).toBe("saved");

  // However old that cursor is: after a 410 the phone would read everything again without this.
  const oldest = `1.${Buffer.from(JSON.stringify([0, -1, "", 0, 7, null, KNOWS])).toString("base64url")}`;
  expect((await sync(phone, { cursor: oldest, knows: KNOWS })).items.map((item) => item.fields?.assigneeId)).toEqual([null, null, null, null]);
  // An app that doesn't know assignees any more has nothing to mix up.
  expect((await post(phone, { cursor: before, knows: ["subtasks"] })).status()).toBe(410);
  expect((await post(phone, { cursor: before })).status()).toBe(410);
  await helperPage.context().close();
});

test("a phone makes, assigns and moves tasks and subtasks by the web's rules, and a refusal says why", async ({ browser, page, request }) => {
  test.setTimeout(120_000);
  const owner = await signUpAndLogIn(page, "Phone mover");
  const web = page.request;
  const [move, garden] = [await json(await web.post("/api/projects", { data: { name: uniqueName("Move") } })), await json(await web.post("/api/projects", { data: { name: uniqueName("Garden") } }))];
  const helperPage = await addEditor(browser, page, move.id, "Phone lifter");
  const theirs = await json(await helperPage.request.post("/api/tasks", { data: { title: "The helper's own task" } }));
  const { members } = await json<{ members: { id: string }[] }>(await web.get(`/api/projects/${move.id}`));
  const [helper] = members;
  const phone = await connectPhone(page, request);
  const read = await readAll(phone, null, KNOWS);

  // A task and its subtask made in one go, the subtask first: it goes in its parent's project.
  const ids = { parent: randomUUID(), subtask: randomUUID() };
  const made = await sync(phone, {
    knows: KNOWS,
    cursor: read.cursor,
    changes: [
      change("task", ids.subtask, null, { title: "Rent a van", status: "TODO", projectId: garden.id, parentId: ids.parent, assigneeId: null }),
      change("task", ids.parent, null, { title: "Move house", status: "TODO", projectId: move.id, parentId: null, assigneeId: helper.id }),
    ],
  });
  expect(made.results.map((result) => result.status)).toEqual(["saved", "saved"]);
  expect(made.results[0].fields).toMatchObject({ projectId: move.id });
  const { rows } = await queryDatabase<{ title: string; parentId: string | null; assigneeId: string | null; projectId: string; via: string }>(
    `SELECT t.title, t."parentId", t."assigneeId", t."projectId", (SELECT via FROM "TaskEvent" WHERE "taskId" = t.id AND kind = 'CREATED') AS via FROM "Task" t WHERE t.id = ANY($1) ORDER BY t.title`,
    [[ids.parent, ids.subtask]],
  );
  expect(rows).toEqual([
    { title: "Move house", parentId: null, assigneeId: helper.id, projectId: move.id, via: "AI Multi for Android" },
    { title: "Rent a van", parentId: ids.parent, assigneeId: null, projectId: move.id, via: "AI Multi for Android" },
  ]);
  // The helper hears of it, as when it's assigned on the web.
  const inbox = async () => (await json<{ notifications: { title: string; url: string | null }[] }>(await helperPage.request.get("/api/notifications"))).notifications.map(({ title, url }) => ({ title, url }));
  await expect.poll(inbox).toContainEqual({ title: `${owner.name} assigned you a task`, url: `/tasks?task=${ids.parent}` });

  // What the web refuses too, each with its reason.
  const refused = await sync(phone, {
    knows: KNOWS,
    cursor: made.cursor,
    changes: [
      change("task", randomUUID(), null, { title: "Under a subtask", parentId: ids.subtask }),
      change("task", randomUUID(), null, { title: "Under nothing", parentId: randomUUID() }),
      change("task", randomUUID(), null, { title: "Under someone else's task", parentId: theirs.id }),
      change("task", randomUUID(), null, { title: "For someone in another project", projectId: garden.id, assigneeId: helper.id }),
      change("task", randomUUID(), null, { title: "For someone, in no project", projectId: null, assigneeId: helper.id }),
      change("task", ids.parent, made.results[1].version!, { title: "For nobody we know", assigneeId: "no-such-member" }),
    ],
  });
  expect(refused.results.map(({ status, reason }) => [status, reason])).toEqual([
    ["refused", "Subtasks can't have their own subtasks."],
    ["refused", "Its parent task isn't on AI Multi."],
    ["refused", "Its parent task isn't on AI Multi."],
    ["refused", "Only someone in the task's project can be assigned to it."],
    ["refused", "Only a task in a project can be assigned to someone."],
    ["refused", "Only someone in the task's project can be assigned to it."],
  ]);

  // Checked off on the phone, and given to the helper, while the parent's page is open: it shows there without a reload.
  await page.goto(`/tasks/${ids.parent}`);
  const subtasks = page.getByRole("region", { name: /^Sub-tasks/ });
  await expect(subtasks).toContainText("0 of 1 subtasks done");
  await expect.poll(() => openSockets(phone.userId)).toBe(1);
  const done = await sync(phone, { knows: KNOWS, cursor: refused.cursor, changes: [change("task", ids.subtask, made.results[0].version!, { status: "DONE", assigneeId: helper.id })] });
  expect(done.results[0]).toMatchObject({ status: "saved", fields: { completedAt: expect.any(String) } });
  await expect(subtasks).toContainText("1 of 1 subtasks done");

  // The parent moves to another project: its subtask goes along, and both lose who had them.
  const moved = await sync(phone, { knows: KNOWS, cursor: done.cursor, changes: [change("task", ids.parent, made.results[1].version!, { projectId: garden.id })] });
  expect(moved.results[0]).toMatchObject({ status: "saved", fields: { assigneeId: null } });
  expect(moved.items.find((item) => item.id === ids.subtask)?.fields).toMatchObject({ status: "DONE", projectId: garden.id, parentId: ids.parent, assigneeId: null });

  // A task someone made in a project they've left is only for them to see.
  const own = await json(await helperPage.request.post("/api/tasks", { data: { title: "Find boxes", projectId: move.id } }));
  await json(await web.delete(`/api/projects/${move.id}/members/${helper.id}`));
  const helperPhone = await connectPhone(helperPage, request);
  const left = await readAll(helperPhone, null, KNOWS);
  const outside = await sync(helperPhone, {
    knows: KNOWS,
    cursor: left.cursor,
    changes: [change("task", own.id, left.items.get(`task:${own.id}`)!.version, { title: "Find more boxes" }), change("task", randomUUID(), null, { title: "Ask the shop", parentId: own.id })],
  });
  const notInProject = ["refused", "You aren't in this task's project, so you can't change it."];
  expect(outside.results.map(({ status, reason }) => [status, reason])).toEqual([notInProject, notInProject]);
  await helperPage.context().close();
});

test("an app that knows the rest of a task gets it, and hears when what it names changes or goes for good; one that doesn't gets what it always got (#787)", async ({ page, request }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Phone painter");
  const web = page.request;
  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Kitchen") } }));
  const section = await json(await web.post(`/api/projects/${project.id}/sections`, { data: { name: "Walls" } }));
  const goal = await json(await web.post("/api/goals", { data: { title: "A new kitchen", targetWeek: "2027-W02" } }));
  const note = await json(await web.post("/api/notes", { data: { title: "Paint", content: "Blue, two cans", projectId: project.id } }));
  const newTask = async (data: Fields) => json<{ id: string; number: number }>(await web.post("/api/tasks", { data }));
  const paint = await newTask({ title: "Paint the walls", projectId: project.id, sectionId: section.id, recurrence: "WEEKLY", noteId: note.id });
  const [sand, buy] = [await newTask({ title: "Sand the walls", projectId: project.id }), await newTask({ title: "Buy paint" })];
  for (const blocker of [sand, buy]) await json(await web.post(`/api/tasks/${paint.id}/dependencies`, { data: { blockedById: blocker.id } }));
  const link = async () => json(await web.post(`/api/goals/${goal.id}/tasks`, { data: { taskId: paint.id } }));
  await link();

  const key = `task:${paint.id}`;
  const older = await connectPhone(page, request);
  const olderFirst = await readAll(older, null, KNOWS);
  expect(Object.keys(olderFirst.items.get(key)!.fields!)).toEqual(["title", "description", "status", "completedAt", "priority", "dueDate", "projectId", "labelIds", "createdAt", "parentId", "assigneeId"]);

  const phone = await connectPhone(page, request);
  const first = await readAll(phone, null, KNOWS_DETAILS);
  expect(first.items.get(key)?.fields).toEqual({
    ...olderFirst.items.get(key)!.fields,
    number: paint.number,
    recurrence: "WEEKLY",
    sectionId: section.id,
    blockedBy: [sand.id, buy.id].sort(),
    goalId: goal.id,
    noteId: note.id,
  });
  expect(first.items.get(`task:${buy.id}`)?.fields).toMatchObject({ number: buy.number, recurrence: "NONE", sectionId: null, blockedBy: [], goalId: null, noteId: null });
  // A phone whose app was updated reads everything once more, its tasks with the rest of them, and then only what changed.
  expect((await post(older, { cursor: olderFirst.cursor, knows: KNOWS_DETAILS })).status()).toBe(410);

  let { cursor } = first;
  /** The task as it comes to the phone after a change on AI Multi, or null when it doesn't come. */
  const after = async (change: () => Promise<unknown>) => {
    await anHourAgo(phone.userId);
    await change();
    const read = await readAll(phone, cursor, KNOWS_DETAILS);
    cursor = read.cursor;
    return read.items.get(key)?.fields ?? null;
  };
  expect(await after(async () => undefined), "nothing changed, so it doesn't come again").toBeNull();
  expect(await after(async () => json(await web.delete(`/api/tasks/${paint.id}/dependencies/${sand.id}`)))).toMatchObject({ blockedBy: [buy.id] });
  expect(await after(async () => json(await web.post(`/api/tasks/${paint.id}/dependencies`, { data: { blockedById: sand.id } })))).toMatchObject({ blockedBy: [sand.id, buy.id].sort() });
  expect(await after(async () => json(await web.delete(`/api/goals/${goal.id}/tasks/${paint.id}`)))).toMatchObject({ goalId: null });
  expect(await after(link)).toMatchObject({ goalId: goal.id });
  // What the task names is deleted, which doesn't show in its updatedAt.
  expect(await after(async () => json(await web.delete(`/api/goals/${goal.id}`)))).toMatchObject({ goalId: null, sectionId: section.id });
  expect(await after(async () => json(await web.delete(`/api/projects/${project.id}/sections/${section.id}`)))).toMatchObject({ sectionId: null, noteId: note.id });
  expect(await after(() => deleteForGood(web, `notes/${note.id}`))).toMatchObject({ noteId: null, blockedBy: [sand.id, buy.id].sort() });
  expect(await after(() => deleteForGood(web, `tasks/${buy.id}`))).toMatchObject({ blockedBy: [sand.id], recurrence: "WEEKLY", number: paint.number });

  // None of that is anything the older app knows, so its copy is as good as it was.
  const olderSecond = await readAll(older, olderFirst.cursor, KNOWS);
  expect(olderSecond.items.get(key)?.version ?? olderFirst.items.get(key)!.version).toBe(olderFirst.items.get(key)!.version);
});

test("a phone changes a task's repeat, section, goal and what blocks it by the web's rules, and tasks never wait for each other in a circle (#787)", async ({ browser, page, request }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Phone builder");
  const web = page.request;
  const newProject = async (name: string) => (await json(await web.post("/api/projects", { data: { name: uniqueName(name) } }))).id;
  const newSection = async (projectId: string, name: string) => (await json(await web.post(`/api/projects/${projectId}/sections`, { data: { name } }))).id;
  const newTask = async (data: Fields) => (await json(await web.post("/api/tasks", { data }))).id;
  const newGoal = async (theirs: APIRequestContext, title: string) => (await json(await theirs.post("/api/goals", { data: { title, targetWeek: "2027-W02" } }))).id;
  const [house, garden] = [await newProject("House"), await newProject("Garden")];
  const [inside, outside, beds] = [await newSection(house, "Inside"), await newSection(house, "Outside"), await newSection(garden, "Beds")];
  const helperPage = await addEditor(browser, page, house, "Phone neighbor");
  const [goal, theirGoal] = [await newGoal(web, "Finish the house"), await newGoal(helperPage.request, "Help next door")];
  const [plan, dig, order] = [await newTask({ title: "Draw the plan", projectId: house }), await newTask({ title: "Dig", projectId: house }), await newTask({ title: "Order stones" })];
  const measure = await newTask({ title: "Measure", parentId: dig });
  const secret = (await json(await helperPage.request.post("/api/tasks", { data: { title: "The neighbor's own task" } }))).id;

  const phone = await connectPhone(page, request);
  const first = await readAll(phone, null, KNOWS_DETAILS);
  let { cursor } = first;
  const versions = new Map([...first.items.values()].map((item) => [item.id, item.version]));
  /** Sends changes to tasks, each to the version the phone has, and keeps what the answer says. */
  const send = async (...changes: [id: string, fields: Fields][]) => {
    const answer = await sync(phone, { knows: KNOWS_DETAILS, cursor, changes: changes.map(([id, fields]) => change("task", id, versions.get(id) ?? null, fields)) });
    for (const item of answer.items) versions.set(item.id, item.version);
    for (const result of answer.results) if (result.version) versions.set(result.id, result.version);
    cursor = answer.cursor;
    return answer.results.map(({ status, fields, reason }) => (reason ? [status, reason] : fields ? [status, fields] : [status]));
  };
  const circle = ["refused", "These tasks would end up waiting on each other."];

  // All at once, while the task's page is open: it shows there without a reload.
  await page.goto(`/tasks/${dig}`);
  await expect(page.getByRole("button", { name: "Repeats: Does not repeat" })).toBeVisible();
  await expect.poll(() => openSockets(phone.userId)).toBe(1);
  expect(await send([dig, { recurrence: "MONTHLY", sectionId: outside, goalId: goal, blockedBy: [plan, order] }])).toEqual([["saved"]]);
  expect(await storedTask(dig)).toMatchObject({ recurrence: "MONTHLY", projectId: house, sectionId: outside, goalId: goal, blockedBy: [plan, order].sort() });
  await expect(page.getByRole("button", { name: "Repeats: Monthly" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Section: Outside" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Order stones/ })).toBeVisible();
  expect(await storedTask(measure), "a subtask is in its parent's section").toMatchObject({ sectionId: outside });

  // What the web doesn't take stays as it was, and the answer says how that is.
  expect(await send([dig, { recurrence: "YEARLY", sectionId: beds, goalId: theirGoal, blockedBy: [plan, order, secret, randomUUID()], number: 1 }])).toEqual([
    ["saved", { recurrence: "MONTHLY", sectionId: outside, goalId: goal, blockedBy: [plan, order].sort(), number: (await storedTask(dig)).number }],
  ]);

  // Tasks in a circle would wait for each other for good. Nothing of such a change is saved, and the others are.
  expect(await send([plan, { title: "Draw it again", blockedBy: [dig] }], [order, { title: "Order more stones" }])).toEqual([circle, ["saved"]]);
  expect(await storedTask(plan)).toMatchObject({ title: "Draw the plan", blockedBy: [] });
  expect(await send([dig, { blockedBy: [dig] }])).toEqual([circle]);
  const [tiles, grout] = [randomUUID(), randomUUID()];
  expect(await send([tiles, { title: "Lay tiles", blockedBy: [grout] }], [grout, { title: "Mix grout", blockedBy: [tiles] }]), "two that are new to each other").toEqual([["saved", expect.anything()], circle]);
  expect(await storedTask(tiles), "the other one was never made").toMatchObject({ blockedBy: [] });
  // Who waits for whom can turn round in one request.
  expect(await send([plan, { blockedBy: [dig] }], [dig, { blockedBy: [order] }])).toEqual([["saved"], ["saved"]]);
  expect([(await storedTask(plan)).blockedBy, (await storedTask(dig)).blockedBy]).toEqual([[dig], [order]]);

  // To another project, straight into a section there, with its subtask, which the phone changed as well.
  expect(await send([measure, { title: "Measure twice", recurrence: "DAILY", sectionId: inside }], [dig, { projectId: garden, sectionId: beds }])).toEqual([["saved", { projectId: garden, sectionId: beds }], ["saved"]]);
  expect(await storedTask(measure)).toMatchObject({ title: "Measure twice", recurrence: "DAILY", projectId: garden, sectionId: beds });
  expect(await send([dig, { projectId: house }]), "and back, into none").toEqual([["saved", { sectionId: null }]]);
  expect([await storedTask(dig), await storedTask(measure)]).toMatchObject([{ projectId: house, sectionId: null }, { projectId: house, sectionId: null }]);
  expect(await send([dig, { recurrence: "NONE", goalId: null, blockedBy: [] }])).toEqual([["saved"]]);
  expect(await storedTask(dig)).toMatchObject({ recurrence: "NONE", goalId: null, blockedBy: [] });

  // What someone else has on a shared task and this person can't see: it doesn't show on their phone, and stays.
  await json(await web.post(`/api/tasks/${dig}/dependencies`, { data: { blockedById: order } }));
  await json(await web.post(`/api/goals/${goal}/tasks`, { data: { taskId: dig } }));
  const helperPhone = await connectPhone(helperPage, request);
  const theirs = await readAll(helperPhone, null, KNOWS_DETAILS);
  expect(theirs.items.get(`task:${dig}`)?.fields).toMatchObject({ blockedBy: [], goalId: null });
  expect(theirs.items.has(`task:${order}`)).toBe(false);
  const fromHelper = await sync(helperPhone, { knows: KNOWS_DETAILS, cursor: theirs.cursor, changes: [change("task", dig, theirs.items.get(`task:${dig}`)!.version, { blockedBy: [tiles, secret], goalId: null, recurrence: "WEEKLY" })] });
  expect(fromHelper.results[0]).toMatchObject({ status: "saved", fields: { blockedBy: [secret] } });
  expect(await storedTask(dig)).toMatchObject({ recurrence: "WEEKLY", goalId: goal, blockedBy: [order, secret].sort() });
  await helperPage.context().close();
});

test("a task a phone made offline gets its number with its first sync, and can wait for a task and come from a note that are as new (#787)", async ({ page, request }) => {
  await signUpAndLogIn(page, "Phone hiker");
  const web = page.request;
  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Hike") } }));
  const phone = await connectPhone(page, request);
  const ids = { note: randomUUID(), hut: randomUUID(), pack: randomUUID() };
  const changes = [
    change("task", ids.hut, null, { title: "Book the hut", status: "TODO", projectId: null, recurrence: "NONE", sectionId: null, blockedBy: [ids.pack], goalId: null, noteId: ids.note }),
    change("task", ids.pack, null, { title: "Pick a date", status: "TODO", projectId: null, recurrence: "WEEKLY", sectionId: null, blockedBy: [], goalId: null, noteId: null }),
    change("note", ids.note, null, { title: "Hike", content: "- [ ] Book the hut", projectId: project.id }),
  ];
  const made = await sync(phone, { knows: KNOWS_DETAILS, changes });
  expect(made.results.map((result) => result.status)).toEqual(["saved", "saved", "saved"]);
  const [hut, pack] = [await storedTask(ids.hut), await storedTask(ids.pack)];
  expect(hut).toMatchObject({ number: expect.any(Number), noteId: ids.note, blockedBy: [ids.pack] });
  expect(pack.number).not.toBe(hut.number);
  expect(made.results[0].fields).toMatchObject({ number: hut.number });
  expect(made.results[1].fields).toMatchObject({ number: pack.number });
  expect(made.results[0].fields).not.toHaveProperty("blockedBy");

  // Sent again, as after an answer that never arrived: the same two, with the numbers they have.
  const again = await sync(phone, { knows: KNOWS_DETAILS, cursor: made.cursor, changes });
  expect(again.results.map(({ status, item }) => [status, item?.fields?.number])).toEqual([["conflict", hut.number], ["conflict", pack.number], ["conflict", undefined]]);
  const { rows } = await queryDatabase<{ n: string }>(`SELECT count(*)::text AS n FROM "Task" WHERE "userId" = $1`, [phone.userId]);
  expect(rows[0].n).toBe("2");
});

test("two phones that change one task both keep their change, and a repeating task finished offline is done once (#787)", async ({ page, request }) => {
  await signUpAndLogIn(page, "Phone watering");
  const web = page.request;
  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Balcony") } }));
  const section = await json(await web.post(`/api/projects/${project.id}/sections`, { data: { name: "Plants" } }));
  const task = await json(await web.post("/api/tasks", { data: { title: "Water the plants", projectId: project.id, recurrence: "DAILY" } }));
  const [phone, tablet] = [await connectPhone(page, request), await connectPhone(page, request)];
  const [onPhone, onTablet] = [await readAll(phone, null, KNOWS_DETAILS), await readAll(tablet, null, KNOWS_DETAILS)];
  const key = `task:${task.id}`;

  const moved = await sync(tablet, { knows: KNOWS_DETAILS, cursor: onTablet.cursor, changes: [change("task", task.id, onTablet.items.get(key)!.version, { sectionId: section.id })] });
  expect(moved.results[0]).toEqual({ kind: "task", id: task.id, status: "saved", version: expect.any(String) });
  // The phone hasn't heard of that. It gets the task as it is now, and sends its own change again on top.
  const late = await sync(phone, { knows: KNOWS_DETAILS, cursor: onPhone.cursor, changes: [change("task", task.id, onPhone.items.get(key)!.version, { recurrence: "WEEKLY" })] });
  expect(late.results[0]).toMatchObject({ status: "conflict", item: { version: moved.results[0].version, fields: { sectionId: section.id, recurrence: "DAILY" } } });
  const both = await sync(phone, { knows: KNOWS_DETAILS, cursor: late.cursor, changes: [change("task", task.id, late.results[0].item!.version, { recurrence: "WEEKLY" })] });
  expect(both.results[0]).toMatchObject({ status: "saved" });
  expect(await storedTask(task.id)).toMatchObject({ sectionId: section.id, recurrence: "WEEKLY", status: "TODO" });

  // Finished without a connection two days before it's sent, and sent again after an answer that never arrived.
  const finished = change("task", task.id, both.results[0].version!, { status: "DONE", completedAt: "2026-12-30T08:15:00.000Z" });
  const done = await sync(phone, { knows: KNOWS_DETAILS, cursor: both.cursor, changes: [finished] });
  expect(done.results[0]).toEqual({ kind: "task", id: task.id, status: "saved", version: expect.any(String) });
  const again = await sync(phone, { knows: KNOWS_DETAILS, cursor: done.cursor, changes: [finished] });
  expect(again.results[0]).toMatchObject({ status: "conflict", item: { version: done.results[0].version, fields: { status: "DONE", completedAt: "2026-12-30T08:15:00.000Z", recurrence: "WEEKLY" } } });
  // As on the web: it's done, keeps its repeat, and is still the only one.
  expect(await storedTask(task.id)).toMatchObject({ status: "DONE", completedAt: "2026-12-30 08:15", recurrence: "WEEKLY" });
  const { rows } = await queryDatabase<{ tasks: string; finished: string }>(
    `SELECT (SELECT count(*)::text FROM "Task" WHERE "projectId" = $1) AS tasks, (SELECT count(*)::text FROM "TaskEvent" WHERE "taskId" = $2 AND kind = 'STATUS') AS finished`,
    [project.id, task.id],
  );
  expect(rows[0]).toEqual({ tasks: "1", finished: "1" });
});

test("a task that follows a GitHub issue keeps what it has from there, and a phone that changes it hears why (#488)", async ({ page, context, request }) => {
  const { projectId, github } = await connectedProject(page, context, "Phone follower");
  await json(await page.request.patch(`/api/projects/${projectId}/github`, { data: { syncIssues: true } }));
  await github.issue("plans", { title: "Too bright", body: "At night.", labels: ["bug"] });
  await syncGithub(page, projectId);
  const phone = await connectPhone(page, request);
  const { items, cursor } = await readAll(phone, null, KNOWS);
  const task = [...items.values()].find((item) => item.kind === "task" && item.fields?.title === "Too bright")!;
  expect(task.fields).toMatchObject({ description: "At night.", status: "TODO", projectId, labelIds: [expect.any(String)] });
  const send = async (fields: Fields) => (await sync(phone, { knows: KNOWS, cursor, changes: [change("task", task.id, task.version, fields)] })).results[0];

  for (const fields of [{ status: "DONE" }, { title: "Mine" }, { description: null }, { labelIds: [] }]) {
    expect(await send(fields), JSON.stringify(fields)).toMatchObject({
      status: "refused",
      reason: "“Too bright” follows issue #1 on GitHub. Change its title, description, status, labels and assignee there.",
    });
  }
  // The rest is people's. What it has from the issue can come along, as it is: all of it is saved the way it was sent.
  expect(await send({ ...task.fields, priority: "HIGH", dueDate: "2026-12-30" })).toEqual({ kind: "task", id: task.id, status: "saved", version: expect.any(String) });
  expect(await json(await page.request.get(`/api/tasks/${task.id}`))).toMatchObject({ title: "Too bright", status: "TODO", priority: "HIGH", dueDate: expect.stringMatching(/^2026-12-30/) });
});

test("a task, note or event deleted for good while the phone changed it goes back under the ID AI Multi gave it (#750)", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Phone keeper");
  const web = page.request;
  const phone = await connectPhone(page, request);
  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Cabin") } }));
  const label = await json(await web.post("/api/labels", { data: { name: "Tools", projectId: project.id } }));
  const task = await json(await web.post("/api/tasks", { data: { title: "Fix the roof", projectId: project.id, labelIds: [label.id] } }));
  const note = await json(await web.post("/api/notes", { data: { title: "Paint", content: "Two cans" } }));
  const event = await json(await web.post("/api/events", { data: { title: "Open the cabin", startDate: "2027-05-01" } }));
  const read = await readAll(phone, null);
  const versionOf = (kind: string, id: string) => read.items.get(`${kind}:${id}`)!.version;

  // The person changed all three on the phone, but they're deleted for good on AI Multi before it syncs.
  await deleteForGood(web, `tasks/${task.id}`, `notes/${note.id}`, `events/${event.id}`);
  const late = await sync(phone, {
    cursor: read.cursor,
    changes: [
      change("task", task.id, versionOf("task", task.id), { title: "Fix the roof and the gutter" }),
      change("note", note.id, versionOf("note", note.id), { content: "Three cans" }),
      change("event", event.id, versionOf("event", event.id), { location: "Lake road 4" }),
    ],
  });
  expect(late.results.map((result) => result.status)).toEqual(["gone", "gone", "gone"]);

  // Every version of the app then sends them as new ones, whole, under the IDs they had.
  const whole = [
    change("task", task.id, null, { title: "Fix the roof and the gutter", description: null, status: "TODO", completedAt: null, priority: "NONE", dueDate: null, projectId: project.id, labelIds: [label.id] }),
    change("note", note.id, null, { title: "Paint", content: "Three cans" }),
    change("event", event.id, null, { title: "Open the cabin", description: null, location: "Lake road 4", date: "2027-05-01" }),
  ];
  const back = await sync(phone, { cursor: late.cursor, changes: whole });
  expect(back.results).toEqual(whole.map(({ kind, id }) => ({ kind, id, status: "saved", version: expect.any(String) })));
  const { rows } = await queryDatabase<{ title: string; userId: string; detail: string }>(
    `SELECT title, "userId", "projectId" AS detail FROM "Task" WHERE id = $1 UNION ALL SELECT title, "userId", content FROM "Note" WHERE id = $2
     UNION ALL SELECT title, "userId", location FROM "Event" WHERE id = $3 ORDER BY title`,
    [task.id, note.id, event.id],
  );
  expect(rows).toEqual([
    { title: "Fix the roof and the gutter", userId: phone.userId, detail: project.id },
    { title: "Open the cabin", userId: phone.userId, detail: "Lake road 4" },
    { title: "Paint", userId: phone.userId, detail: "Three cans" },
  ]);

  // Sent again, as after an answer that never arrived: nothing is made twice. The person's other phones get the items
  // as they are now, and not that they're gone.
  const again = await sync(phone, { cursor: back.cursor, changes: whole });
  expect(again.results.map(({ status, item }) => [status, item?.version])).toEqual(back.results.map(({ version }) => ["conflict", version]));
  const other = await readAll(phone, read.cursor);
  expect(whole.map(({ kind, id }) => other.items.get(`${kind}:${id}`)?.version)).toEqual(back.results.map(({ version }) => version));

  // Subtasks are deleted for good with their parent. From an app that knows them (#742), one goes back as a task of its
  // own, or under its parent when that goes back too.
  const wood = await json(await web.post("/api/tasks", { data: { title: "Order wood" } }));
  const measure = await json(await web.post("/api/tasks", { data: { title: "Measure the shed", parentId: wood.id } }));
  const call = await json(await web.post("/api/tasks", { data: { title: "Call the yard", parentId: wood.id } }));
  await deleteForGood(web, `tasks/${wood.id}`);
  const alone = await sync(phone, { knows: KNOWS, changes: [change("task", measure.id, null, { title: "Measure the shed twice", parentId: null })] });
  expect(alone.results[0]).toMatchObject({ status: "saved" });
  const together = await sync(phone, {
    knows: KNOWS,
    changes: [change("task", call.id, null, { title: "Call the yard today", parentId: wood.id }), change("task", wood.id, null, { title: "Order more wood", parentId: null })],
  });
  expect(together.results.map((result) => result.status)).toEqual(["saved", "saved"]);
  const { rows: tasks } = await queryDatabase<{ title: string; parentId: string | null }>(`SELECT title, "parentId" FROM "Task" WHERE id = ANY($1) ORDER BY title`, [[wood.id, measure.id, call.id]]);
  expect(tasks).toEqual([
    { title: "Call the yard today", parentId: wood.id },
    { title: "Measure the shed twice", parentId: null },
    { title: "Order more wood", parentId: null },
  ]);
});

test("only someone who could see an item when it was deleted for good sends it back, and its ID tells nobody else anything (#750)", async ({ browser, page, request }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Phone conductor");
  const web = page.request;
  const project = await json(await web.post("/api/projects", { data: { name: uniqueName("Choir") } }));
  const memberPage = await addEditor(browser, page, project.id, "Phone singer");
  const newTask = async (title: string) => (await json(await web.post("/api/tasks", { data: { title, projectId: project.id } }))).id;
  const tasks = { hall: await newTask("Book the hall"), songs: await newTask("Print the songs"), gift: await newTask("Buy a gift"), pianist: await newTask("Find a pianist") };
  const phone = await connectPhone(memberPage, request);
  const read = await readAll(phone, null);
  for (const id of Object.values(tasks)) expect(read.items.get(`task:${id}`)?.fields).toBeTruthy();
  /** What a phone, the member's unless another is named, hears when it sends an item back as a new one. */
  const sendBack = async (kind: string, id: string, from: Phone = phone) =>
    (await sync(from, { changes: [change(kind, id, null, { title: "From the member's phone", projectId: project.id })] })).results[0];
  const refused = (kind: string, id: string) => ({ kind, id, status: "refused", reason: "AI Multi couldn't read this change. Updating the app may help." });

  // Everyone in the project could see it: what the member had goes back, as a task of the member's.
  await deleteForGood(web, `tasks/${tasks.songs}`);
  expect(await sendBack("task", tasks.songs)).toMatchObject({ status: "saved" });
  const { rows } = await queryDatabase<{ title: string; userId: string; projectId: string }>(`SELECT title, "userId", "projectId" FROM "Task" WHERE id = $1`, [tasks.songs]);
  expect(rows).toEqual([{ title: "From the member's phone", userId: phone.userId, projectId: project.id }]);

  // Out of the project, a task is only its owner's. The member's phone can't tell whether it's still there.
  const takeOut = async (theirs: APIRequestContext, id: string, title: string) =>
    json(await theirs.patch(`/api/tasks/${id}`, { data: { title, status: "TODO", priority: "NONE", recurrence: "NONE", dueDate: "", description: "", projectId: null, labelIds: [] } }));
  await takeOut(web, tasks.gift, "Buy a gift");
  expect(await sendBack("task", tasks.gift)).toEqual(refused("task", tasks.gift));
  await deleteForGood(web, `tasks/${tasks.gift}`);
  expect(await sendBack("task", tasks.gift)).toEqual(refused("task", tasks.gift));

  // Nor can its owner's phone, about the task the member has now and takes out.
  const ownersPhone = await connectPhone(page, request);
  await takeOut(memberPage.request, tasks.songs, "Print the songs at home");
  expect(await sendBack("task", tasks.songs, ownersPhone)).toEqual(refused("task", tasks.songs));

  // Neither can someone who was removed from the project, about any task in it.
  const { members } = await json<{ members: { id: string }[] }>(await web.get(`/api/projects/${project.id}`));
  await json(await web.delete(`/api/projects/${project.id}/members/${members[0].id}`));
  await deleteForGood(web, `tasks/${tasks.pianist}`);
  const neverMade = `c${randomUUID().replaceAll("-", "").slice(0, 24)}`;
  for (const id of [tasks.hall, tasks.pianist, neverMade]) expect(await sendBack("task", id)).toEqual(refused("task", id));

  // An ID counts for its own kind only, and as long as AI Multi keeps the record that the item was deleted (90 days).
  const note = await json(await memberPage.request.post("/api/notes", { data: { title: "Warm-ups", content: "Hum" } }));
  await deleteForGood(memberPage.request, `notes/${note.id}`);
  expect(await sendBack("event", note.id)).toEqual(refused("event", note.id));
  await queryDatabase(`DELETE FROM "SyncRecord" WHERE "itemId" = $1`, [note.id]);
  expect(await sendBack("note", note.id)).toEqual(refused("note", note.id));

  // What goes with a deleted account stays gone. The database records none of it outside projects, so what it last
  // recorded of the songs is that they left the project, which its owner can still open.
  expect(await sendBack("task", tasks.songs, ownersPhone)).toEqual(refused("task", tasks.songs));
  await queryDatabase(`DELETE FROM "User" WHERE id = $1`, [phone.userId]);
  expect(await sendBack("task", tasks.songs, ownersPhone)).toEqual(refused("task", tasks.songs));
  await memberPage.context().close();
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
  expect((await post(phone, { knows: "subtasks" as unknown as string[] })).status(), "what it knows is a list").toBe(400);
  expect((await request.get("/api/mobile/sync")).status()).toBe(405);
});

test("the database records what a row's updatedAt can't show, whatever code makes the change, and nothing for a deleted account's own items", async () => {
  // The triggers of prisma/migrations/20261220120000_add_sync_records and 20261222140000_sync_subtasks_and_assignees,
  // driven with SQL: a broken one would fail the app's own writes. Only an app that knows them reads those of a subtask,
  // an assignee or a project's members (#742).
  const { prefix, sql, records, step } = syncRecords();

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
    ["access P b -", "access PC d -", "members P - P", "members PC - PC"],
  );
  await step(
    `INSERT INTO "TaskLabel" ("taskId", "labelId") VALUES ({t1}, {la}), ({t1}, {lp}), ({s1}, {lp}), ({tc}, {lc}), ({tc}, {lpc}), ({sc}, {lc}), ({td}, {lpc})`,
    ["subtask s1 a P", "subtask sc c PC", "task t1 a P", "task tc c PC", "task td d PC"],
  );
  await step(`DELETE FROM "Label" WHERE id = {lp}`, ["label lp - P", "subtask s1 a P", "task t1 a P"]);

  // Who has a task shows in its updatedAt, except when their place in the project is deleted.
  await step(`UPDATE "Task" SET "assigneeId" = {m1}, "updatedAt" = "updatedAt" + interval '1 second' WHERE id IN ({t1}, {s1}, {t2})`, []);
  await step(`UPDATE "Task" SET "assigneeId" = NULL, "updatedAt" = "updatedAt" + interval '1 second' WHERE id = {t1}`, []);
  await step(`UPDATE "ProjectMember" SET name = 'b again', "updatedAt" = ${UTC_NOW} WHERE id = {m1}`, ["members P - P"]);
  await step(`UPDATE "ProjectMember" SET role = 'ADMIN', "updatedAt" = ${UTC_NOW} WHERE id = {m1}`, []);
  await step(`DELETE FROM "ProjectMember" WHERE id = {m1}`, ["access P b -", "assignee t2 b P", "members P - P", "subtask s1 a P"]);
  await step(`INSERT INTO "ProjectMember" (id, "projectId", "userId", name, "updatedAt") VALUES ({m1}, {P}, {b}, 'b', ${UTC_NOW})`, ["access P b -", "members P - P"]);
  await step(`UPDATE "Task" SET "assigneeId" = {m1}, "updatedAt" = "updatedAt" + interval '1 second' WHERE id = {t2}`, []);

  await step(`UPDATE "Task" SET "projectId" = NULL WHERE id IN ({t1}, {s1})`, ["subtask s1 a P", "task t1 a P"]);
  await step(`UPDATE "Task" SET title = 't1 again', "updatedAt" = ${UTC_NOW} WHERE id = {t1}`, []);
  await step(`DELETE FROM "Project" WHERE id = {P}`, ["access P a -", "access P b -", "assignee t2 b -", "event e1 a P", "note n1 a P", "task t2 b P"]);
  await step(
    `DELETE FROM "Note" WHERE id = {n1}; DELETE FROM "Task" WHERE id = {t1}; DELETE FROM "Event" WHERE id = {e1}; DELETE FROM "Label" WHERE id = {la}`,
    ["event e1 a -", "label la a -", "note n1 a -", "subtask s1 a -", "task t1 a -"],
  );

  // An account deleted with a project someone else is in: that person's records, and none for its own items,
  // which nobody could read. Which cascade runs first decides the project on d's label record, so not that.
  await sql(`DELETE FROM "User" WHERE id = {c}`);
  const deleted = await records();
  expect(deleted).toEqual(expect.arrayContaining(["access PC d -", "task td d PC"]));
  expect(deleted.filter((record) => !record.startsWith("task td d "))).toEqual(["access PC d -"]);

  await step(`UPDATE "Project" SET "userId" = {a} WHERE id = {Q}`, ["access Q a -", "access Q d -"]);
  await step(`INSERT INTO "ProjectMember" (id, "projectId", name, "updatedAt") VALUES ({m3}, {Q}, 'invited', ${UTC_NOW})`, ["members Q - Q"]);
  await step(`UPDATE "ProjectMember" SET "userId" = {b} WHERE id = {m3}`, ["access Q b -"]);
  await step(`DELETE FROM "User" WHERE id = {b}`, []);
  await sql(`DELETE FROM "User" WHERE id IN ({a}, {d})`);
  await records();
});

test("the database records what blocks a task, and a section, goal or note of it that goes for good, for apps that know the rest of a task (#787)", async () => {
  // The triggers of prisma/migrations/20270101200000_sync_task_details, driven the same way.
  const { prefix, sql, records, step } = syncRecords();
  await step(
    `INSERT INTO "User" (id, email, "updatedAt") SELECT '${prefix}' || n, '${prefix}' || n || '@example.test', ${UTC_NOW} FROM unnest(ARRAY['a', 'b']) AS n;
     INSERT INTO "Project" (id, name, "userId", "updatedAt") VALUES ({P}, 'P', {a}, ${UTC_NOW});
     INSERT INTO "ProjectSection" (id, name, color, position, "projectId", "updatedAt") VALUES ({S}, 'S', 'rose', 0, {P}, ${UTC_NOW});
     INSERT INTO "WeeklyGoal" (id, title, "targetWeek", "userId", "updatedAt") VALUES ({G}, 'G', '2027-W01', {a}, ${UTC_NOW});
     INSERT INTO "Note" (id, title, "userId", "updatedAt") VALUES ({N}, 'N', {a}, ${UTC_NOW});
     INSERT INTO "Task" (id, title, "userId", "projectId", "parentId", "sectionId", "goalId", "noteId", "updatedAt") VALUES ({t1}, 't1', {a}, {P}, NULL, {S}, {G}, {N}, ${UTC_NOW}),
       ({s1}, 's1', {a}, {P}, {t1}, {S}, NULL, NULL, ${UTC_NOW}), ({t2}, 't2', {b}, {P}, NULL, NULL, NULL, NULL, ${UTC_NOW}), ({t3}, 't3', {a}, NULL, NULL, NULL, NULL, NULL, ${UTC_NOW}),
       ({t4}, 't4', {b}, NULL, NULL, NULL, NULL, NULL, ${UTC_NOW});`,
    [],
  );
  const waits = (...pairs: [string, string][]) => `INSERT INTO "TaskDependency" (id, "taskId", "blockedById") VALUES ${pairs.map(([task, blocker]) => `({${task}-${blocker}}, {${task}}, {${blocker}})`).join(", ").replaceAll("-", "_")}`;
  await step(waits(["t1", "t2"], ["t1", "t3"], ["s1", "t2"], ["t4", "t1"]), ["subtask_details s1 a P", "task_details t1 a P", "task_details t4 b -"]);
  await step(`DELETE FROM "TaskDependency" WHERE id = {t1_t3}`, ["task_details t1 a P"]);
  await step(waits(["t1", "t3"]), ["task_details t1 a P"]);

  // Who can see a blocker changes with its project.
  await step(`UPDATE "Task" SET title = 't2 again', "updatedAt" = ${UTC_NOW} WHERE id = {t2}`, []);
  await step(`UPDATE "Task" SET "projectId" = NULL, "updatedAt" = ${UTC_NOW} WHERE id = {t2}`, ["subtask_details s1 a P", "task t2 b P", "task_details t1 a P"]);
  await step(`UPDATE "Task" SET "projectId" = {P}, "updatedAt" = ${UTC_NOW} WHERE id = {t2}`, ["subtask_details s1 a P", "task_details t1 a P"]);

  // Taken off by the app, a section or a goal shows in the task's updatedAt. Deleted for good, it doesn't.
  await step(`UPDATE "Task" SET "sectionId" = NULL, "goalId" = NULL, "updatedAt" = "updatedAt" + interval '1 second' WHERE id = {t1}`, []);
  await step(`UPDATE "Task" SET "sectionId" = {S}, "goalId" = {G}, "updatedAt" = "updatedAt" + interval '1 second' WHERE id = {t1}`, []);
  await step(`DELETE FROM "ProjectSection" WHERE id = {S}`, ["subtask_details s1 a P", "task_details t1 a P"]);
  await step(`DELETE FROM "WeeklyGoal" WHERE id = {G}`, ["task_details t1 a P"]);
  await step(`DELETE FROM "Note" WHERE id = {N}`, ["note N a -", "task_details t1 a P"]);

  // A blocker deleted for good is off the tasks that waited for it. A task deleted itself has the one record it always had.
  await step(`DELETE FROM "Task" WHERE id = {t3}`, ["task t3 a -", "task_details t1 a P"]);
  await step(`DELETE FROM "Task" WHERE id = {t1}`, ["subtask s1 a P", "task t1 a P", "task_details t4 b -"]);

  // Nobody can read what goes with a deleted account. What waited for its tasks is someone else's.
  await step(`INSERT INTO "Task" (id, title, "userId", "updatedAt") VALUES ({t5}, 't5', {a}, ${UTC_NOW}), ({t6}, 't6', {a}, ${UTC_NOW})`, []);
  await step(waits(["t5", "t6"], ["t4", "t6"]), ["task_details t4 b -", "task_details t5 a -"]);
  await sql(`DELETE FROM "User" WHERE id = {a}`);
  expect((await records()).filter((record) => record.includes("_details"))).toEqual(["task_details t4 b -"]);
  await sql(`DELETE FROM "User" WHERE id = {b}`);
  await records();
});
