import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { logIn, signUpAndLogIn, uniqueName } from "./helpers";

// Files attached to notes and tasks (#743). Each device is a browser of its own, with its own storage, so what one has
// the other gets only over a real WebRTC connection between them; the live-updates Worker's stand-in
// (tests/e2e/realtime-stub.ts) passes their connection messages.

/** The browsers a test opens besides its own, closed after it. */
const others: BrowserContext[] = [];
test.afterEach(async () => {
  await Promise.all(others.splice(0).map((context) => context.close()));
});

/** Another of the person's devices, logged in the way they would. */
async function anotherDevice(browser: Browser, baseURL: string | undefined, { email, password }: { email: string; password: string }) {
  const context = await browser.newContext({ baseURL });
  others.push(context);
  const page = await context.newPage();
  await page.goto("/login");
  await logIn(page, email, password);
  await expect(page).toHaveURL(/\/$/);
  return page;
}

/** A real PNG of one color, `width` by `height`. */
function png(width: number, height: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x55)]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

async function addNote(page: Page) {
  const title = uniqueName("Note with files");
  const note = (await (await page.request.post("/api/notes", { data: { title, content: "Photos from the trip." } })).json()) as { id: string };
  return { title, address: `/notes?openNote=${note.id}&focus=content` };
}

const attachments = (page: Page) => page.getByRole("region", { name: "Attachments" });
const attach = (page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) => attachments(page).locator('input[type="file"]').setInputFiles(files);
/** The size a shown picture has, or 0 while it hasn't loaded. */
const pictureWidth = (page: Page, where = "[role=dialog] img[alt]:not([alt=''])") =>
  page.locator(where).last().evaluate((image) => (image as HTMLImageElement).naturalWidth);

test("a photo on a note opens on another device after one click, and stays there", async ({ page, browser, baseURL }) => {
  const person = await signUpAndLogIn(page, "E2E files");
  const { address } = await addNote(page);
  await page.goto(address);
  await attach(page, [{ name: "beach.png", mimeType: "image/png", buffer: png(320, 200) }]);
  await expect(attachments(page).getByRole("button", { name: "Open beach.png" })).toBeEnabled();

  const laptop = await anotherDevice(browser, baseURL, person);
  await laptop.goto(address);
  await attachments(laptop).getByRole("button", { name: "Get beach.png from another device" }).click();
  const viewer = laptop.getByRole("dialog", { name: "beach.png" });
  await expect(viewer.getByRole("img", { name: "beach.png" })).toBeVisible();
  await expect.poll(() => pictureWidth(laptop)).toBe(320);
});
