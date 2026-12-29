import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { queryDatabase, sessionUserId, uniqueName } from "./helpers";
import { realtimeStubPort } from "./realtime-stub";

// Files attached to notes and tasks (#743), for the tests of the website (attachments.spec.ts) and of phones with the
// Android app (mobile-files.spec.ts).

/** Where files wait for other devices when there's no bucket (src/lib/attachments/waiting-files.ts). */
export const WAITING_FILES_DIR = path.join(os.tmpdir(), "ai-multi-waiting-files");

export const fixture = (name: string) => path.join(process.cwd(), "tests", "fixtures", name);

/** Whether a file waits in the cloud for a device: AI Multi says so, and the folder that stands in for the bucket has it. */
export async function inCloud(id: string) {
  const { rows } = await queryDatabase(`SELECT 1 FROM "WaitingFile" WHERE "attachmentId" = $1 AND "storedAt" IS NOT NULL`, [id]);
  return rows.length === 1 && existsSync(path.join(WAITING_FILES_DIR, id));
}

/** As if a week had passed since a file came to the cloud, and the daily cleanup had run. */
export async function letAWeekPass(page: Page, id: string) {
  await queryDatabase(`UPDATE "WaitingFile" SET "storedAt" = "storedAt" - interval '7 days' WHERE "attachmentId" = $1 AND "storedAt" IS NOT NULL`, [id]);
  expect((await page.request.get("/api/cron/cleanup")).ok()).toBe(true);
}

/** Opens a page, and waits until it hears of teammates' changes. */
export async function listen(page: Page, address: string) {
  const userId = await sessionUserId(page.context());
  await page.goto(address);
  const sockets = async () => (await (await fetch(`http://127.0.0.1:${realtimeStubPort()}/test/sockets?user=${userId}`)).json()) as { open: number };
  await expect.poll(async () => (await sockets()).open).toBeGreaterThan(0);
}

export async function addTask(page: Page, data: Record<string, unknown> = {}) {
  const response = await page.request.post("/api/tasks", { data: { title: uniqueName("Task with files"), ...data } });
  expect(response.status()).toBe(201);
  return `/tasks/${((await response.json()) as { id: string }).id}`;
}

/** Opens a task's page and waits until it listens: its title takes typing only then. */
export async function openTask(page: Page, address: string) {
  await page.goto(address);
  await expect(page.getByLabel("Title")).toBeEditable();
}

export const attachments = (page: Page) => page.getByRole("region", { name: "Attachments" });
/** Attaches files from the device. A note's page has no such region until it has files: its tools attach them (#782). */
export async function pick(page: Page, ...names: string[]) {
  // The page shows before it listens, and files picked by then are lost. Its title takes typing only once it does.
  await expect(page.getByLabel("Title", { exact: true })).toBeEditable();
  await attachments(page).or(page.locator("[data-note-page]")).locator('input[type="file"]').setInputFiles(names.map(fixture));
}
/** The button on a file that opens it, or gets it here first. */
export const file = (page: Page, action: "Open" | "Play" | "Get", name: string) => attachments(page).getByRole("button", { name: `${action} ${name}`, exact: true });
/** The files a browser's private storage has for the site: their sizes, by attachment. */
export const kept = (page: Page) =>
  page.evaluate(async () => {
    const answer = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const found: Record<string, number> = {};
    for (const { name } of await indexedDB.databases()) {
      if (!name?.startsWith("ai-multi-files:")) continue;
      const database = await answer(indexedDB.open(name));
      if (database.objectStoreNames.contains("files")) {
        const files = database.transaction("files").objectStore("files");
        const [ids, blobs] = await Promise.all([answer(files.getAllKeys()), answer(files.getAll() as IDBRequest<Blob[]>)]);
        ids.forEach((id, index) => (found[String(id)] = blobs[index].size));
      }
      database.close();
    }
    return found;
  });
