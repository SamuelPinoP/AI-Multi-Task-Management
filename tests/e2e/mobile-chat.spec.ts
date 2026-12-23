import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Client } from "pg";
import { fcmStubUrl, type PhoneMessage } from "./fcm-stub";
import { addEditor, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";
import { connectPhone, type Phone } from "./phone";
import { realtimeStubPort } from "./realtime-stub";

// Project chats for the Android app (#746): the requests the phone sends to /api/mobile/chats (SamuelPinoP/Multi#858 and
// #859), with a token this test mints as sign-in stores them (./phone.ts), beside the same chats on the website. The
// push messages reach Firebase's stand-in (./fcm-stub.ts), and the files AI Multi itself, which stands in for the bucket
// here and answers as it would (src/app/api/mobile/chat-files).

type Author = { id: string; name: string };
type File = { id: string; name: string; type: string; size: number };
type Message = { id: string; author: Author; mine: boolean; text: string; pinned: boolean; createdAt: string; editedAt: string | null; files: File[] };
type OlderMessages = { messages: Message[]; older: string | null };
type Chat = { reset: boolean; messages: Message[]; deleted: string[]; older?: string | null; cursor: string; newSince: string };
type ChatRow = { projectId: string; name: string; people: number; unread: number; lastMessage: { id: string; text: string; files: number; mine: boolean; author: Author } | null };
type Upload = { id: string; url: string; headers: Record<string, string>; expiresAt: string };

const READ_ONLY = "AI Multi lets this app only read. Disconnect it on AI Multi and connect it again to make changes here.";

const contexts: BrowserContext[] = [];
test.afterAll(async () => Promise.all(contexts.map((context) => context.close())));

async function json<T>(response: APIResponse, status = 200): Promise<T> {
  const text = await response.text();
  expect(response.status(), `${response.url()}: ${text}`).toBe(status);
  // Nobody's email address, in any answer to the phone.
  if (response.url().includes("/api/mobile/")) expect(text).not.toContain("@example.test");
  return JSON.parse(text) as T;
}

/** One request as the app sends it: its token as a bearer token, JSON in and out. */
function call(phone: Phone, method: "GET" | "POST" | "DELETE", address: string, data?: unknown) {
  return phone.request.fetch(`/api/mobile/chats${address}`, { method, headers: { authorization: `Bearer ${phone.token}` }, ...(data === undefined ? {} : { data }) });
}

const chats = async (phone: Phone) => (await json<{ chats: ChatRow[] }>(await call(phone, "GET", ""))).chats;
const open = async (phone: Phone, projectId: string, query = "") => json<Chat>(await call(phone, "GET", `/${projectId}${query}`));
const since = (phone: Phone, projectId: string, { cursor }: Chat) => open(phone, projectId, `?since=${cursor}`);
const send = (phone: Phone, projectId: string, message: { id?: string; text?: string; uploads?: string[]; read?: boolean }) =>
  call(phone, "POST", `/${projectId}/messages`, { id: randomUUID(), text: "", ...message });
const sent = async (phone: Phone, projectId: string, text: string) => (await json<{ message: Message }>(await send(phone, projectId, { text }), 201)).message;
const texts = (messages: { text: string }[]) => messages.map((message) => message.text);

/** Sends a message as someone does on the website. */
const write = async (page: Page, projectId: string, message: string) =>
  json<{ id: string }>(await page.request.post(`/api/projects/${projectId}/comments`, { data: { message } }), 201);

const newProject = async (page: Page, name: string) => (await json<{ id: string }>(await page.request.post("/api/projects", { data: { name: uniqueName(name) } }), 201)).id;

type Person = { page: Page; name: string; phone: Phone };

/** A project's owner and an editor, each signed in on a browser of their own, with a phone that has only its token. */
async function team(browser: Browser, request: APIRequestContext): Promise<{ projectId: string; owner: Person; member: Person }> {
  const context = await browser.newContext();
  contexts.push(context);
  const ownerPage = await context.newPage();
  await signUpAndLogIn(ownerPage, "Chat owner");
  const projectId = await newProject(ownerPage, "Phone chat");
  const memberPage = await addEditor(browser, ownerPage, projectId, "Chat member");
  contexts.push(memberPage.context());
  const person = async (page: Page): Promise<Person> => {
    const phone = await connectPhone(page, request);
    const { rows } = await queryDatabase<{ name: string }>(`SELECT name FROM "User" WHERE id = $1`, [phone.userId]);
    return { page, name: rows[0].name, phone };
  };
  return { projectId, owner: await person(ownerPage), member: await person(memberPage) };
}

/** Messages that are there already, a minute apart up to `until`, in SQL: sending them would take a while. */
async function addMessages(projectId: string, userId: string, count: number, until: string) {
  await queryDatabase(
    `INSERT INTO "ProjectComment" (id, "projectId", "userId", message, "createdAt", "updatedAt")
     SELECT gen_random_uuid()::text, $1, $2, 'Message ' || n, t, t
     FROM generate_series(1, $3::int) n, LATERAL (SELECT (now() AT TIME ZONE 'utc') - $4::interval - ($3::int - n) * interval '1 minute' AS t) times`,
    [projectId, userId, count, until],
  );
}

test("the phone lists the person's chats as the Chats page does, each with its last message and what's unread", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const quiet = await newProject(owner.page, "Aaa quiet");
  const read = await newProject(owner.page, "Read chat");
  const archived = await newProject(owner.page, "Archived");
  await write(owner.page, read, "Only my own words");
  await write(owner.page, archived, "Finished");
  await json(await owner.page.request.patch(`/api/projects/${archived}`, { data: { name: "Archived", status: "ARCHIVED" } }));
  await write(owner.page, projectId, "Homepage copy is ready.");
  await write(member.page, projectId, "Looks good.");
  const last = await write(member.page, projectId, "Can we lock it\n by Thursday?");

  const listed = await chats(owner.phone);
  expect(listed.map(({ projectId: id, people, unread }) => ({ id, people, unread }))).toEqual([
    { id: projectId, people: 2, unread: 2 },
    { id: read, people: 1, unread: 0 },
    { id: quiet, people: 1, unread: 0 },
  ]);
  expect(listed[0]).toEqual({
    projectId,
    name: expect.stringContaining("Phone chat"),
    color: null,
    people: 2,
    unread: 2,
    lastMessage: { id: last.id, author: { id: member.phone.userId, name: member.name }, mine: false, text: "Can we lock it by Thursday?", files: 0, createdAt: expect.stringMatching(/^\d{4}-.*Z$/) },
  });
  expect(listed[1].lastMessage).toMatchObject({ mine: true, text: "Only my own words" });
  expect(listed[2].lastMessage).toBeNull();
  // The same chats, in the same order, as on the website.
  await owner.page.goto("/chats");
  const rows = owner.page.getByRole("list", { name: "Project chats" }).getByRole("link");
  await expect(rows).toHaveText(listed.map((chat) => new RegExp(chat.name)));

  // An archived project's chat isn't in the list, but it still opens.
  expect(texts((await open(owner.phone, archived)).messages)).toEqual(["Finished"]);
  // Everyone has read what they wrote themselves.
  expect((await chats(member.phone)).map((chat) => chat.unread)).toEqual([0]);
});

test("a chat opens with its newest messages, older ones come a page at a time, and then only what changed", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  await addMessages(projectId, member.phone.userId, 120, "2 hours");
  // Messages of the same moment, across the edge of the first page, still come once each.
  await queryDatabase(`UPDATE "ProjectComment" p SET "createdAt" = n."createdAt" FROM "ProjectComment" n WHERE p."projectId" = $1 AND n."projectId" = $1 AND n.message = 'Message 72' AND p.message IN ('Message 69', 'Message 70', 'Message 71')`, [
    projectId,
  ]);

  const newest = await open(owner.phone, projectId);
  expect(newest).toMatchObject({ reset: true, deleted: [], older: expect.any(String), cursor: expect.any(String) });
  expect(newest.messages).toHaveLength(50);
  const pages = [newest.messages];
  for (let older = newest.older; older; ) {
    const page = await json<OlderMessages>(await call(owner.phone, "GET", `/${projectId}?before=${older}`));
    expect(Object.keys(page).sort()).toEqual(["messages", "older"]);
    pages.unshift(page.messages);
    older = page.older;
  }
  expect(pages.map((page) => page.length)).toEqual([20, 50, 50]);
  const all = pages.flat();
  expect(new Set(all.map((message) => message.id)).size).toBe(120);
  expect(all).toEqual([...all].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : 1)));
  expect(all.at(-1)).toEqual({
    id: expect.any(String),
    author: { id: member.phone.userId, name: member.name },
    mine: false,
    text: "Message 120",
    pinned: false,
    createdAt: expect.any(String),
    editedAt: null,
    files: [],
  });

  // Nothing changed, so there's nothing to download.
  const quiet = await since(owner.phone, projectId, newest);
  expect(quiet).toEqual({ reset: false, messages: [], deleted: [], cursor: expect.any(String), newSince: expect.any(String) });

  // Everything that can happen to a message, on the website and in an older page too.
  const [edited, pinned, deleted] = [all[3], all[60], all[119]];
  const address = (message: Message) => `/api/projects/${projectId}/comments/${message.id}`;
  await json(await member.page.request.patch(address(pinned), { data: { pinned: true } }));
  await json(await member.page.request.patch(address(edited), { data: { message: "Message 4, better" } }));
  await json(await member.page.request.delete(address(deleted)));
  const added = await write(owner.page, projectId, "One more");
  const changed = await since(owner.phone, projectId, quiet);
  expect(changed).toMatchObject({
    reset: false,
    messages: [
      { ...edited, text: "Message 4, better", editedAt: expect.any(String) },
      { ...pinned, pinned: true, editedAt: null },
      { id: added.id, text: "One more", mine: true },
    ],
    deleted: [deleted.id],
  });
  expect(changed.messages).toHaveLength(3);
  expect(changed).not.toHaveProperty("older");
  // An answer that got lost: the same cursor brings the same again.
  expect(await since(owner.phone, projectId, quiet)).toMatchObject({ messages: changed.messages, deleted: changed.deleted });
  expect(await since(owner.phone, projectId, changed)).toMatchObject({ messages: [], deleted: [] });

  // Messages also go with their author's account.
  await queryDatabase(`DELETE FROM "User" WHERE id = $1`, [member.phone.userId]);
  const gone = await since(owner.phone, projectId, changed);
  expect(gone).toMatchObject({ reset: false, messages: [] });
  expect(gone.deleted.sort()).toEqual(all.map((message) => message.id).filter((id) => id !== deleted.id).sort());
});

test("a phone that missed too much starts again from the newest messages", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  await write(member.page, projectId, "Welcome");
  const first = await open(owner.phone, projectId);
  await addMessages(projectId, member.phone.userId, 201, "0 minutes");
  const again = await since(owner.phone, projectId, first);
  expect(again.reset).toBe(true);
  expect(again.messages).toHaveLength(50);
  expect(again.older).toEqual(expect.any(String));
  expect(await since(owner.phone, projectId, again)).toMatchObject({ reset: false, messages: [], deleted: [] });

  // A cursor of another chat, or none of AI Multi's, says nothing about this one.
  const other = await open(owner.phone, await newProject(owner.page, "Other chat"));
  expect(other).toMatchObject({ reset: true, messages: [], older: null });
  expect((await since(owner.phone, projectId, other)).reset).toBe(true);
  expect((await open(owner.phone, projectId, "?since=x")).reset).toBe(true);
  expect(await json(await call(owner.phone, "GET", `/${projectId}?before=x`), 400)).toEqual({ error: expect.any(String) });
});

test("a message saved while another is still being saved is never missed", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const before = await open(owner.phone, projectId);
  const slow = new Client({ connectionString: process.env.DATABASE_URL });
  await slow.connect();
  try {
    await slow.query("BEGIN");
    await slow.query(`INSERT INTO "ProjectComment" (id, "projectId", "userId", message, "updatedAt") VALUES ($1, $2, $3, 'Slow', (now() AT TIME ZONE 'utc'))`, [randomUUID(), projectId, member.phone.userId]);
    // The other message waits for the first: saved sooner, it would move the phone past the one it can't see yet.
    const quick = sent(member.phone, projectId, "Quick");
    const waits = () => queryDatabase(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = 746 AND objid = hashtext($1)::bigint & 4294967295`, [projectId]);
    await expect.poll(async () => (await waits()).rowCount).toBe(1);
    const meanwhile = await since(owner.phone, projectId, before);
    expect(meanwhile.messages).toEqual([]);
    await slow.query("COMMIT");
    await quick;
    expect(texts((await since(owner.phone, projectId, meanwhile)).messages).sort()).toEqual(["Quick", "Slow"]);
  } finally {
    await slow.end();
  }
});

test("a message from the phone does what one from the website does: mentions, activity, unread counts and open pages", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const openSockets = async ({ userId }: Phone) => ((await (await fetch(`http://127.0.0.1:${realtimeStubPort()}/test/sockets?user=${userId}`)).json()) as { open: number }).open;
  for (const { page, phone } of [owner, member]) {
    await page.goto(`/projects/${projectId}/chat`);
    await expect.poll(() => openSockets(phone)).toBe(1);
  }

  const text = `@${owner.name} the copy is ${uniqueName("ready")}`;
  const message = await sent(member.phone, projectId, `  ${text}\n`);
  expect(message).toMatchObject({ mine: true, text, author: { id: member.phone.userId, name: member.name }, files: [], editedAt: null });
  // On the owner's open page, and on the member's own: the phone sent it, not that page (#744).
  for (const { page } of [owner, member]) await expect(page.getByText(text)).toBeVisible({ timeout: 3_000 });

  const mentions = () => queryDatabase<{ userId: string; body: string }>(`SELECT "userId", body FROM "Notification" WHERE type = 'MENTION' AND url = $1`, [`/chats?project=${projectId}`]);
  await expect.poll(async () => (await mentions()).rows).toEqual([{ userId: owner.phone.userId, body: text }]);
  const activity = await queryDatabase<{ userId: string; action: string }>(`SELECT "userId", action FROM "Activity" WHERE "projectId" = $1 AND message LIKE 'Added a discussion comment%'`, [projectId]);
  expect(activity.rows).toEqual([{ userId: member.phone.userId, action: "COMMENTED" }]);
});

test("reading and sending mark the chat as read, unless the phone says that it wasn't read", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const unread = async () => (await chats(member.phone))[0].unread;
  await open(member.phone, projectId, "?read=1");
  await write(owner.page, projectId, "First");
  const fetched = await open(member.phone, projectId);
  expect(await unread(), "fetching alone reads nothing").toBe(1);
  const read = await open(member.phone, projectId, "?read=1");
  expect(read.newSince, "the message is new, though this request read it").toBe(fetched.newSince);
  expect(read.newSince < read.messages[0].createdAt).toBe(true);
  expect(await unread()).toBe(0);
  const next = await open(member.phone, projectId, `?since=${read.cursor}&read=1`);
  expect(next.newSince > read.messages[0].createdAt).toBe(true);

  await write(owner.page, projectId, "Second");
  await json(await send(member.phone, projectId, { text: "Written before it came", read: false }), 201);
  expect(await unread(), "sent once the phone was back online").toBe(1);
  await json(await send(member.phone, projectId, { text: "Yes" }), 201);
  expect(await unread()).toBe(0);
  await write(owner.page, projectId, "Third");
  expect(await json(await call(member.phone, "POST", `/${projectId}/read`))).toEqual({ read: true });
  expect(await unread()).toBe(0);
});

test("sending the same message again never posts it twice", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const message = { id: randomUUID(), text: "Sent on the train" };
  const first = await json(await send(member.phone, projectId, message), 201);
  expect(await json(await send(member.phone, projectId, message))).toEqual(first);
  // Twice at once: one is saved, and both answers bring it.
  const twin = { id: randomUUID(), text: "Impatient" };
  const answers = await Promise.all([1, 2, 3].map(() => send(member.phone, projectId, twin)));
  expect(answers.map((answer) => answer.status()).sort()).toEqual([200, 200, 201]);
  expect(texts((await open(owner.phone, projectId)).messages)).toEqual(["Sent on the train", "Impatient"]);
  const { rowCount } = await queryDatabase(`SELECT 1 FROM "Activity" WHERE "projectId" = $1 AND message LIKE 'Added a discussion comment%'`, [projectId]);
  expect(rowCount).toBe(2);

  // Someone else's message, or one in another chat, isn't shown to whoever knows its ID.
  expect(await json(await send(owner.phone, projectId, message), 409)).toEqual({ error: "This message couldn't be sent. Send it again as a new message." });
  expect((await send(owner.phone, await newProject(owner.page, "Other chat"), message)).status()).toBe(409);
});

test("the person edits and deletes their own messages, and nobody else's", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const { id } = await sent(member.phone, projectId, "Teh copy is ready");
  await queryDatabase(`UPDATE "ProjectComment" SET "createdAt" = "createdAt" - interval '1 minute', "updatedAt" = "updatedAt" - interval '1 minute' WHERE id = $1`, [id]);
  const theirs = await open(owner.phone, projectId);
  const at = `/${projectId}/messages/${id}`;

  const { message } = await json<{ message: Message }>(await call(member.phone, "POST", at, { text: " The copy is ready " }));
  expect(message).toMatchObject({ id, text: "The copy is ready", mine: true, editedAt: expect.any(String) });
  expect(await since(owner.phone, projectId, theirs)).toMatchObject({ messages: [{ ...message, mine: false }], deleted: [] });
  expect(await json(await call(member.phone, "POST", at, { text: " " }), 400)).toEqual({ error: "A message without files needs some text." });

  for (const refused of [await call(owner.phone, "POST", at, { text: "Mine now" }), await call(owner.phone, "DELETE", at)]) {
    expect(await json(refused, 403)).toEqual({ error: "You can only change your own messages." });
  }
  expect(await json(await call(member.phone, "DELETE", at))).toEqual({ deleted: true });
  expect(await json(await call(member.phone, "DELETE", at)), "the answer got lost").toEqual({ deleted: true });
  expect(await since(owner.phone, projectId, theirs)).toMatchObject({ messages: [], deleted: [id] });
  // Too late to change it, and it doesn't come back when the phone sends it again.
  for (const late of [await call(member.phone, "POST", at, { text: "Wait" }), await send(member.phone, projectId, { id, text: "The copy is ready" })]) {
    expect(await json(late, 410)).toEqual({ error: "This message was deleted." });
  }
});

test("files go straight to where they're kept and back, without the app's token", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const [pdf, photo] = await Promise.all(["sample-brief.pdf", "sample-photo.png"].map((name) => readFile(path.join(process.cwd(), "tests", "fixtures", name))));
  const ask = (files: unknown) => call(member.phone, "POST", `/${projectId}/uploads`, { files });
  const wanted = [{ name: "Brief für Ana.pdf", size: pdf.length }, { name: "photo.png", size: photo.length }];
  const { uploads } = await json<{ uploads: Upload[] }>(await ask(wanted));
  expect(uploads.map((upload) => upload.headers)).toEqual([{ "Content-Type": "application/pdf" }, { "Content-Type": "image/png" }]);
  for (const { url, expiresAt } of uploads) {
    expect(url).not.toContain("/api/mobile/chats/");
    expect(Math.abs(Date.parse(expiresAt) - Date.now() - 600_000)).toBeLessThan(30_000);
  }
  const put = ({ url, headers }: Upload, data: Buffer, more = {}) => request.put(url, { headers: { ...headers, ...more }, data });

  // Before every file is there, the message waits, and can be sent again as it is.
  const message = { id: randomUUID(), text: "The brief", uploads: uploads.map((upload) => upload.id) };
  expect((await put(uploads[0], pdf)).status()).toBe(200);
  expect(await json(await send(member.phone, projectId, message), 422)).toEqual({ error: "A file of this message didn't arrive in full. Send it again." });
  // The bucket takes exactly the file the link is for, and no token.
  expect((await put(uploads[1], photo, { authorization: `Bearer ${member.phone.token}` })).status()).toBe(400);
  expect((await put(uploads[1], photo.subarray(1))).status()).toBe(403);
  expect((await put(uploads[1], photo, { "Content-Type": "text/html" })).status()).toBe(403);
  expect((await open(owner.phone, projectId)).messages).toEqual([]);
  expect((await put(uploads[1], photo)).status()).toBe(200);
  const { message: saved } = await json<{ message: Message }>(await send(member.phone, projectId, message), 201);
  expect(saved.files).toEqual([
    { id: expect.any(String), name: "Brief für Ana.pdf", type: "application/pdf", size: pdf.length },
    { id: expect.any(String), name: "photo.png", type: "image/png", size: photo.length },
  ]);
  expect(await json(await send(member.phone, projectId, message))).toEqual({ message: saved });
  expect((await chats(owner.phone))[0].lastMessage).toMatchObject({ text: "The brief", files: 2 });
  // An upload makes one message.
  expect((await send(member.phone, projectId, { uploads: [uploads[0].id] })).status()).toBe(422);

  // On the website, and on another phone.
  const download = await owner.page.request.get(`/api/projects/${projectId}/attachments/${saved.files[0].id}/download`);
  expect((await download.body()).equals(pdf)).toBe(true);
  const links = async (phone: Phone, chat: string, ids: string[]) => (await json<{ files: { id: string; url: string; expiresAt: string }[] }>(await call(phone, "GET", `/${chat}/files?ids=${ids.join(",")}`))).files;
  const ids = saved.files.map((file) => file.id);
  const files = await links(owner.phone, projectId, ["gone", ...ids]);
  expect(files.map((file) => file.id).sort()).toEqual([...ids].sort());
  const link = files.find((file) => file.id === ids[1])!;
  const whole = await request.get(link.url);
  expect(whole.headers()["content-type"]).toBe("image/png");
  expect((await whole.body()).equals(photo)).toBe(true);
  const part = await request.get(link.url, { headers: { range: "bytes=10-19" } });
  expect([part.status(), part.headers()["content-range"]]).toEqual([206, `bytes 10-19/${photo.length}`]);
  expect((await part.body()).equals(photo.subarray(10, 20))).toBe(true);
  expect((await request.get(link.url, { headers: { authorization: `Bearer ${owner.phone.token}` } })).status()).toBe(400);
  expect((await request.get(link.url.replace(/.$/, (last) => (last === "A" ? "B" : "A")))).status()).toBe(403);
  // Only through a chat the person is in, and the file's own.
  expect(await links(owner.phone, await newProject(owner.page, "Other chat"), ids)).toEqual([]);

  // The website's own files open on the phone too, and a message with files needs no text.
  const form = { message: "", attachments: { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("From the website") } };
  const web = await json<{ id: string; attachments: { id: string }[] }>(await owner.page.request.post(`/api/projects/${projectId}/comments`, { multipart: form }), 201);
  const [notes] = await links(member.phone, projectId, [web.attachments[0].id]);
  expect(await (await request.get(notes.url)).text()).toBe("From the website");
  expect((await json<{ message: Message }>(await call(member.phone, "POST", `/${projectId}/messages/${saved.id}`, { text: "" }))).message).toMatchObject({ text: "", files: saved.files });

  // Deleting the message deletes its files.
  await json(await call(member.phone, "DELETE", `/${projectId}/messages/${saved.id}`));
  expect(await links(owner.phone, projectId, ids)).toEqual([]);
  expect((await request.get(link.url)).status()).toBe(404);

  // The website's rules, in its words.
  const refusal = async (files: unknown) => (await json<{ error: string }>(await ask(files), 400)).error;
  expect(await refusal(Array.from({ length: 6 }, () => wanted[0]))).toBe("Please attach 5 files or fewer per message.");
  expect(await refusal([{ name: "setup.exe", size: 1 }])).toBe("setup.exe is not an allowed attachment type.");
  expect(await refusal([{ name: "big.pdf", size: 20 * 1024 * 1024 }])).toBe("big.pdf is 20.0 MB and exceeds the 10.0 MB limit for this file type.");
});

test("every new message reaches the other people's phones within seconds, with only its project's ID", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  /** A phone of theirs with an address, as its first sync gives it, and the messages Firebase took for it. */
  const withPush = async (page: Page) => {
    const phone = await connectPhone(page, request);
    const address = `e2e-fid-${randomUUID()}`;
    const synced = await request.post("/api/mobile/sync", { headers: { authorization: `Bearer ${phone.token}` }, data: { account: phone.userId, cursor: null, changes: [], push: address } });
    expect(await json(synced)).toMatchObject({ push: true });
    return { phone, address, heard: async () => (await (await request.get(`${fcmStubUrl()}/test/messages?fid=${address}`)).json()) as PhoneMessage[] };
  };
  const [author, authorsTablet, reader, readersTablet] = [await withPush(member.page), await withPush(member.page), await withPush(owner.page), await withPush(owner.page)];
  const outsider = await browser.newContext();
  contexts.push(outsider);
  const strangersPage = await outsider.newPage();
  await signUpAndLogIn(strangersPage, "Chat stranger");
  const stranger = await withPush(strangersPage);

  // In the middle of a conversation too: each of them, not only the first. The stand-in takes only messages with the
  // type and the project's ID, and nothing says "changed", so no phone syncs because of a chat.
  const messages: { id: string; at: number }[] = [];
  for (const text of ["Are you there?", "The copy is ready", "Tell me what you think"]) messages.push({ id: (await sent(author.phone, projectId, text)).id, at: Date.now() });
  for (const phone of [reader, readersTablet]) {
    await expect.poll(phone.heard).toEqual(messages.map(() => ({ at: expect.any(Number), type: "chat", projectId })));
    (await phone.heard()).forEach(({ at }, index) => expect(at - messages[index].at).toBeLessThan(3_000));
  }

  // Sent again, edited, pinned and deleted: nothing new to show. Then one from the website.
  await json(await send(author.phone, projectId, { id: messages[0].id, text: "Are you there?" }));
  await json(await call(author.phone, "POST", `/${projectId}/messages/${messages[0].id}`, { text: "Anyone there?" }));
  await json(await member.page.request.patch(`/api/projects/${projectId}/comments/${messages[1].id}`, { data: { pinned: true } }));
  await json(await call(author.phone, "DELETE", `/${projectId}/messages/${messages[2].id}`));
  await write(member.page, projectId, "From my computer");
  await expect.poll(async () => (await reader.heard()).length).toBe(4);
  // The person who wrote them all, someone who isn't in the project, and a phone that was disconnected hear nothing.
  await json(await owner.page.request.delete(`/api/connected-apps/${(await queryDatabase<{ grantId: string }>(`SELECT "grantId" FROM "PhonePush" WHERE address = $1`, [readersTablet.address])).rows[0].grantId}`));
  await write(member.page, projectId, "One more");
  await expect.poll(async () => (await reader.heard()).length).toBe(5);
  expect((await readersTablet.heard()).length).toBe(4);
  for (const phone of [author, authorsTablet, stranger]) expect(await phone.heard()).toEqual([]);

  // Firebase no longer knows the address, as after the app was uninstalled: the next message is the last try.
  expect((await request.post(`${fcmStubUrl()}/test/gone?fid=${reader.address}`)).ok()).toBe(true);
  await write(member.page, projectId, "Gone");
  await expect.poll(async () => (await queryDatabase(`SELECT 1 FROM "PhonePush" WHERE address = $1`, [reader.address])).rowCount).toBe(0);
});

test("only the project's people reach its chat, and a connection that may only read changes nothing for others", async ({ browser, request }) => {
  const { projectId, owner, member } = await team(browser, request);
  const { id } = await sent(member.phone, projectId, "Between us");
  const requests = (phone: Phone): Record<string, () => Promise<APIResponse>> => ({
    open: () => call(phone, "GET", `/${projectId}`),
    files: () => call(phone, "GET", `/${projectId}/files?ids=x`),
    read: () => call(phone, "POST", `/${projectId}/read`),
    send: () => send(phone, projectId, { text: "Hello" }),
    edit: () => call(phone, "POST", `/${projectId}/messages/${id}`, { text: "Hello" }),
    delete: () => call(phone, "DELETE", `/${projectId}/messages/${id}`),
    uploads: () => call(phone, "POST", `/${projectId}/uploads`, { files: [{ name: "a.txt", size: 1 }] }),
  });
  const statuses = async (phone: Phone) => Object.fromEntries(await Promise.all(Object.entries(requests(phone)).map(async ([name, ask]) => [name, (await ask()).status()])));

  const viewer = await connectPhone(member.page, request, ["read"]);
  expect(await statuses(viewer)).toEqual({ open: 200, files: 200, read: 200, send: 403, edit: 403, delete: 403, uploads: 403 });
  expect(await json(await send(viewer, projectId, { text: "Hello" }), 403)).toEqual({ error: READ_ONLY });
  expect((await chats(viewer)).map((chat) => chat.projectId)).toEqual([projectId]);

  const everything = (status: number) => ({ open: status, files: status, read: status, send: status, edit: status, delete: status, uploads: status });
  expect(await statuses({ ...member.phone, token: "nobody's" })).toEqual(everything(401));
  expect((await request.get("/api/mobile/chats")).status()).toBe(401);

  // Someone taken out of the project loses the chat, with words for them: a 404 without `error` means an AI Multi without chats.
  const { rows } = await queryDatabase<{ id: string }>(`SELECT id FROM "ProjectMember" WHERE "projectId" = $1 AND "userId" = $2`, [projectId, member.phone.userId]);
  await json(await owner.page.request.delete(`/api/projects/${projectId}/members/${rows[0].id}`));
  expect(await statuses(member.phone)).toEqual(everything(404));
  expect(await json(await requests(member.phone).open(), 404)).toEqual({ error: "You're not in this project any more." });
  expect(await chats(member.phone)).toEqual([]);
  expect(texts((await open(owner.phone, projectId)).messages)).toEqual(["Between us"]);

  for (const body of [undefined, [], { id: "1", text: "Hello" }, { text: "Hello" }]) {
    expect((await call(owner.phone, "POST", `/${projectId}/messages`, body)).status(), JSON.stringify(body)).toBe(400);
  }
});
