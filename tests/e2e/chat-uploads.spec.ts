import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { Client } from "pg";
import { queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";

// A project chat message whose files go straight to the storage, ahead of it. When the message can't be sent, it's back in
// the box with its files, and the next try brings along the uploads that arrived instead of starting them all again (#764).
// There's no bucket here: the page's tests answer for it, and the server's have the local folder stand in for it.

const TOO_SLOW = "Uploading these files took over an hour, so the message wasn't sent. Send fewer files at a time, or smaller ones.";
const NOT_WHOLE = "A file of this message didn't arrive in full. Send it again.";
const SAVING_FAILED = "Failed to create project comment";
const TEXT = "The first day in the garden";

/** Someone with a project of their own, whose chat isn't open yet. */
async function newProject(page: Page) {
  await signUpAndLogIn(page, "Chat uploads");
  const response = await page.request.post("/api/projects", { data: { name: uniqueName("E2E chat uploads") } });
  return ((await response.json()) as { id: string }).id;
}

/** What a message brings along: its uploads' IDs, then the names of the files that come in the request itself. */
function broughtAlong(request: Request) {
  const body = request.postDataBuffer()?.toString("latin1") ?? "";
  if (request.headers()["content-type"] === "application/json") return (JSON.parse(body) as { preparedAttachmentIds: string[] }).preparedAttachmentIds;
  const uploads = /name="preparedAttachmentIds"\s+(\[.*\])/.exec(body)?.[1] ?? "[]";
  return [...(JSON.parse(uploads) as string[]), ...Array.from(body.matchAll(/name="attachments"; filename="([^"]+)"/g), ([, name]) => name)];
}

test.describe("the page", () => {
  type Refusal = { status: number; json: { error: string; unusableUploadIds?: string[] } };

  /**
   * Opens a new project's chat, and answers for the bucket, where videos go; other files go with their message. `log` is
   * what the page asks for: links for files, uploads and messages. Uploads are called after their file, with a number that
   * counts all of them: "one.webm#1". Those that start together can arrive in any order, so the log has them by number (#774).
   */
  async function openChat(page: Page) {
    const projectId = await newProject(page);
    const log: string[] = [];
    let asked = 0;
    const chat = {
      log,
      /** What the server answers to the next messages. After these it saves them, without their files, which it doesn't have. */
      refusals: [] as Refusal[],
      /** What the bucket does with a file. */
      bucket: (route: Route, name: string): Promise<void> => route.fulfill({ status: 200, body: name }),
      /** What happens before the page gets its links. */
      beforeLinks: async () => {},
      async attach(...names: string[]) {
        const buffer = await readFile(path.join(process.cwd(), "tests", "fixtures", "sample-clip.webm"));
        await page.locator('input[type="file"][multiple]').setInputFiles(names.map((name) => ({ name, mimeType: "", buffer })));
        await page.getByPlaceholder("Type here", { exact: true }).fill(TEXT);
      },
      send: () => page.getByRole("button", { name: "Send message" }).click(),
      /** The message is back in the box with its files, and the chat says why. */
      async expectBack(reason: string, files: number) {
        await expect(page.getByText(reason, { exact: true })).toBeVisible();
        await expect(page.locator("article").filter({ hasText: TEXT })).toHaveCount(0);
        await expect(page.getByPlaceholder("Type here", { exact: true })).toHaveValue(TEXT);
        await expect(page.getByRole("list", { name: "Files to send" }).getByRole("listitem")).toHaveCount(files);
      },
      async expectSent(messages = 1) {
        await expect(page.locator("article").filter({ hasText: TEXT }).getByText("You", { exact: true })).toHaveCount(messages);
        await expect(page.getByPlaceholder("Type here", { exact: true })).toHaveValue("");
        await expect(page.getByRole("list", { name: "Files to send" })).toHaveCount(0);
      },
    };
    await page.route(`**/api/projects/${projectId}/attachments/uploads`, async (route) => {
      const { files } = route.request().postDataJSON() as { files: { clientId: string; name: string }[] };
      log.push(`links for ${files.map((file) => file.name).join(", ")}`);
      await chat.beforeLinks();
      const links = files.map(({ clientId, name }) => {
        if (!name.endsWith(".webm")) return { clientId, strategy: "multipart", provider: "vercel-blob" };
        const uploadId = `${name}#${(asked += 1)}`;
        return { clientId, strategy: "direct-s3", uploadId, uploadUrl: `/e2e-bucket/${encodeURIComponent(uploadId)}`, uploadMethod: "PUT", uploadHeaders: { "Content-Type": "video/webm" } };
      });
      return route.fulfill({ json: { files: links } });
    });
    await page.route("**/e2e-bucket/*", (route) => {
      const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!);
      log.push(`upload ${name}`);
      const together = log.splice(log.findLastIndex((entry) => !entry.startsWith("upload ")) + 1);
      log.push(...together.sort((a, b) => Number(a.split("#")[1]) - Number(b.split("#")[1])));
      return chat.bucket(route, name);
    });
    await page.route(`**/api/projects/${projectId}/comments`, (route) => {
      log.push(`message with ${broughtAlong(route.request()).join(", ")}`);
      const refusal = chat.refusals.shift();
      return refusal ? route.fulfill(refusal) : route.continue({ headers: { ...route.request().headers(), "content-type": "application/json" }, postData: JSON.stringify({ message: TEXT }) });
    });
    await page.goto(`/projects/${projectId}/chat`);
    await expect(page.getByPlaceholder("Type here", { exact: true })).toBeVisible();
    return chat;
  }

  test("the next try at a message brings along the files that arrived", async ({ page }) => {
    const { log, refusals, attach, send, expectBack, expectSent } = await openChat(page);
    refusals.push({ status: 500, json: { error: SAVING_FAILED } });
    await attach("one.webm", "two.webm");
    await send();
    await expectBack(SAVING_FAILED, 2);
    expect(log.splice(0)).toEqual(["links for one.webm, two.webm", "upload one.webm#1", "upload two.webm#2", "message with one.webm#1, two.webm#2"]);
    await send();
    await expectSent();
    expect(log.splice(0)).toEqual(["message with one.webm#1, two.webm#2"]);

    // An upload makes one message: the same file in the next one is a new upload.
    await attach("one.webm");
    await send();
    await expectSent(2);
    expect(log).toEqual(["links for one.webm", "upload one.webm#3", "message with one.webm#3"]);
  });

  test("files that go with the message go with its next try too", async ({ page }) => {
    const { log, refusals, attach, send, expectBack, expectSent } = await openChat(page);
    refusals.push({ status: 500, json: { error: SAVING_FAILED } });
    await attach("notes.txt", "one.webm");
    await send();
    await expectBack(SAVING_FAILED, 2);
    expect(log.splice(0)).toEqual(["links for notes.txt, one.webm", "upload one.webm#1", "message with one.webm#1, notes.txt"]);
    await send();
    await expectSent();
    expect(log).toEqual(["links for notes.txt", "message with one.webm#1, notes.txt"]);
  });

  test("a file that was cut off is uploaded again, and one still on its way isn't started twice", async ({ page }) => {
    const chat = await openChat(page);
    const { log, attach, send, expectBack, expectSent } = chat;
    let arrive = () => {};
    const arrives = new Promise<void>((resolve) => (arrive = resolve));
    chat.bucket = async (route, name) => {
      if (name === "two.webm#2") return route.abort("connectionreset");
      if (name === "three.webm#3") await arrives;
      return route.fulfill({ status: 200 });
    };
    await attach("one.webm", "two.webm", "three.webm");
    await send();
    await expectBack("The upload was interrupted. Check your connection and try again.", 3);
    // The message can be back before the last upload has arrived.
    await expect.poll(() => log).toEqual(["links for one.webm, two.webm, three.webm", "upload one.webm#1", "upload two.webm#2", "upload three.webm#3"]);
    log.splice(0);
    await send();
    await expect.poll(() => log).toEqual(["links for two.webm", "upload two.webm#4"]);
    // The message waits for the file that's still on its way.
    await page.waitForTimeout(500);
    log.push("three.webm#3 arrives");
    arrive();
    await expectSent();
    expect(log).toEqual(["links for two.webm", "upload two.webm#4", "three.webm#3 arrives", "message with one.webm#1, two.webm#4, three.webm#3"]);
  });

  test("a file that's cut off while the next try gets its links isn't left out of the message", async ({ page }) => {
    const chat = await openChat(page);
    const { log, attach, send, expectBack, expectSent } = chat;
    let cutOff = () => {};
    const isCutOff = new Promise<void>((resolve) => (cutOff = resolve));
    chat.bucket = async (route, name) => {
      if (name === "two.webm#2") await isCutOff;
      return /#[12]$/.test(name) ? route.abort("connectionreset") : route.fulfill({ status: 200 });
    };
    await attach("one.webm", "two.webm");
    await send();
    await expectBack("The upload was interrupted. Check your connection and try again.", 2);
    await expect.poll(() => log).toEqual(["links for one.webm, two.webm", "upload one.webm#1", "upload two.webm#2"]);
    log.splice(0);
    chat.beforeLinks = async () => {
      const failed = page.waitForEvent("requestfailed", (request) => request.url().includes("two.webm"));
      cutOff();
      await failed;
    };
    await send();
    await expect.poll(() => log).toEqual(["links for one.webm", "upload one.webm#3"]);
    await expectBack("The upload was interrupted. Check your connection and try again.", 2);
    expect(log.splice(0)).toEqual(["links for one.webm", "upload one.webm#3"]);
    chat.beforeLinks = async () => {};
    await send();
    await expectSent();
    expect(log).toEqual(["links for two.webm", "upload two.webm#4", "message with one.webm#3, two.webm#4"]);
  });

  test("an earlier try's upload that the server can't use any more is uploaded again, once", async ({ page }) => {
    const { log, refusals, attach, send, expectBack, expectSent } = await openChat(page);
    refusals.push({ status: 500, json: { error: SAVING_FAILED } });
    await attach("one.webm", "two.webm");
    await send();
    await expectBack(SAVING_FAILED, 2);
    log.splice(0);

    // The new upload doesn't do either, so the message comes back, with the server's words.
    refusals.push({ status: 422, json: { error: TOO_SLOW, unusableUploadIds: ["one.webm#1"] } }, { status: 422, json: { error: NOT_WHOLE, unusableUploadIds: ["one.webm#3"] } });
    await send();
    await expectBack(NOT_WHOLE, 2);
    expect(log.splice(0)).toEqual(["message with one.webm#1, two.webm#2", "links for one.webm", "upload one.webm#3", "message with one.webm#3, two.webm#2"]);

    refusals.push({ status: 422, json: { error: TOO_SLOW, unusableUploadIds: ["two.webm#2"] } });
    await send();
    await expectSent();
    expect(log).toEqual(["links for one.webm", "upload one.webm#4", "message with one.webm#4, two.webm#2", "links for two.webm", "upload two.webm#5", "message with one.webm#4, two.webm#5"]);
  });

  test("an upload that took over an hour isn't started again by itself", async ({ page }) => {
    const { log, refusals, attach, send, expectBack, expectSent } = await openChat(page);
    refusals.push({ status: 422, json: { error: TOO_SLOW, unusableUploadIds: ["one.webm#1"] } });
    await attach("one.webm", "two.webm");
    await send();
    await expectBack(TOO_SLOW, 2);
    expect(log.splice(0)).toEqual(["links for one.webm, two.webm", "upload one.webm#1", "upload two.webm#2", "message with one.webm#1, two.webm#2"]);
    await send();
    await expectSent();
    expect(log).toEqual(["links for one.webm", "upload one.webm#3", "message with one.webm#3, two.webm#2"]);
  });

  test("an hour after asking for their links, the files are uploaded again", async ({ page }) => {
    await page.clock.install();
    const { log, refusals, attach, send, expectBack, expectSent } = await openChat(page);
    refusals.push({ status: 500, json: { error: SAVING_FAILED } }, { status: 500, json: { error: SAVING_FAILED } });
    await attach("one.webm");
    await send();
    await expectBack(SAVING_FAILED, 1);
    expect(log.splice(0)).toEqual(["links for one.webm", "upload one.webm#1", "message with one.webm#1"]);
    await page.clock.fastForward("58:00");
    await send();
    await expect.poll(() => log).toEqual(["message with one.webm#1"]);
    await expectBack(SAVING_FAILED, 1);
    log.splice(0);
    await page.clock.fastForward("02:00");
    await send();
    await expectSent();
    expect(log).toEqual(["links for one.webm", "upload one.webm#2", "message with one.webm#2"]);
  });
});

test.describe("the server", () => {
  const FOLDER = path.join(process.cwd(), "public", "uploads", "project-chat");
  const added: string[] = [];
  test.afterAll(async () => Promise.all(added.map((name) => rm(path.join(FOLDER, name), { force: true }))));

  /** An upload of a five-byte file, as asking for its link and sending `arrived` leaves it. */
  async function upload(projectId: string, { minutesLeft = 60, arrived = "video" } = {}) {
    const id = randomUUID();
    const name = `${id}.webm`;
    await mkdir(FOLDER, { recursive: true });
    await writeFile(path.join(FOLDER, name), arrived);
    added.push(name);
    await queryDatabase(
      `INSERT INTO "ProjectChatAttachmentUpload" (id, "projectId", "userId", "fileName", "originalName", "fileType", "fileSize", url, "storageProvider", "storageKey", "expiresAt")
       SELECT $1, id, "userId", $3, 'one.webm', 'video/webm', 5, $4, 'LOCAL', $3, (now() AT TIME ZONE 'utc') + make_interval(mins => $5) FROM "Project" WHERE id = $2`,
      [id, projectId, name, `/uploads/project-chat/${name}`, minutesLeft],
    );
    return id;
  }

  /** Sends a message with these uploads: the answer's status, and its body. */
  async function send(page: Page, projectId: string, message: string, uploads: string[]) {
    const response = await page.request.post(`/api/projects/${projectId}/comments`, { data: { message, preparedAttachmentIds: uploads } });
    return { status: response.status(), body: (await response.json()) as { error?: string; unusableUploadIds?: string[]; attachments?: { id: string }[] } };
  }

  async function expectFile(page: Page, projectId: string, { status, body }: Awaited<ReturnType<typeof send>>) {
    expect(status, body.error).toBe(201);
    expect(body.attachments).toHaveLength(1);
    const file = await page.request.get(`/api/projects/${projectId}/attachments/${body.attachments![0].id}/download`);
    expect(file.status()).toBe(200);
    expect(await file.text()).toBe("video");
  }

  test("a message that can't be saved leaves its uploads for the next try", async ({ page }) => {
    const projectId = await newProject(page);
    const video = await upload(projectId);
    // PostgreSQL can't store this character, so saving the message fails.
    expect((await send(page, projectId, "Zero \u0000", [video])).status).toBe(500);
    await expectFile(page, projectId, await send(page, projectId, "Again", [video]));
  });

  test("of two messages with the same upload at once, the second is refused", async ({ page }) => {
    const projectId = await newProject(page);
    const video = await upload(projectId);
    const turn = new Client({ connectionString: process.env.DATABASE_URL });
    await turn.connect();
    try {
      // While the test has the chat's turn (the trigger project_chat_changed), both messages find the upload and wait.
      await turn.query("BEGIN");
      await turn.query("SELECT pg_advisory_xact_lock(746, hashtext($1))", [projectId]);
      const answers = Promise.all(["One", "Two"].map((message) => send(page, projectId, message, [video])));
      const waits = () => queryDatabase(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = 746 AND objid = hashtext($1)::bigint & 4294967295`, [projectId]);
      await expect.poll(async () => (await waits()).rowCount).toBe(2);
      await turn.query("COMMIT");
      const [sent, refused] = (await answers).sort((a, b) => a.status - b.status);
      expect(refused).toEqual({ status: 422, body: { error: NOT_WHOLE, unusableUploadIds: [video] } });
      await expectFile(page, projectId, sent);
    } finally {
      await turn.end();
    }
    const { comments } = (await (await page.request.get(`/api/projects/${projectId}/comments`)).json()) as { comments: unknown[] };
    expect(comments).toHaveLength(1);
  });

  test("the answer names each upload that has to come again, and keeps the others", async ({ page }) => {
    const projectId = await newProject(page);
    const [fine, late, cutOff] = await Promise.all([upload(projectId), upload(projectId, { minutesLeft: -1 }), upload(projectId, { arrived: "vid" })]);
    const cleanedUp = randomUUID();
    expect(await send(page, projectId, "All four", [late, fine, cutOff, cleanedUp])).toEqual({ status: 422, body: { error: TOO_SLOW, unusableUploadIds: [late, cutOff, cleanedUp] } });
    expect(await send(page, projectId, "Two of them", [fine, cutOff])).toEqual({ status: 422, body: { error: NOT_WHOLE, unusableUploadIds: [cutOff] } });
    await expectFile(page, projectId, await send(page, projectId, "The one that's fine", [fine]));
  });
});
