import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { middayTimeZone, signUpAndLogIn, uniqueName } from "./helpers";

// What the database sends for each list of tasks (#768). The free plan sends 5 GB a month, and lists that read whole
// descriptions could use that up without the browser ever getting them, so no check in a page sees it. This one starts a
// second server on the same build and database, with a wire of its own in between that keeps what comes through.

test.skip(process.env.E2E_SERVER_MODE !== "start", "Two dev servers can't share a folder.");

// The day's tasks are on Today and the Calendar, so the browser runs where it's midday.
test.use({ timezoneId: middayTimeZone() });

/** A port that's free right now. */
async function freePort() {
  const server = net.createServer().listen(0, "localhost");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

/** A way to the database that keeps what it answers, one list for each connection. */
async function tapDatabase() {
  const target = new URL(process.env.DATABASE_URL!);
  const answers: Buffer[][] = [];
  const sockets = new Set<net.Socket>();
  const tap = net.createServer((app) => {
    const database = net.connect(Number(target.port || 5432), target.hostname.replace(/^\[|\]$/g, ""));
    const answer: Buffer[] = [];
    answers.push(answer);
    database.on("data", (chunk) => answer.push(chunk));
    for (const [socket, other] of [[app, database], [database, app]]) {
      sockets.add(socket);
      socket.on("error", () => other.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        other.destroy();
      });
    }
    app.pipe(database).pipe(app);
  });
  tap.listen(0, "localhost");
  await once(tap, "listening");
  const url = new URL(target);
  url.hostname = "localhost";
  url.port = String((tap.address() as AddressInfo).port);
  return {
    url: url.toString(),
    /** Starts over: only what comes from now on counts. */
    forget: () => answers.forEach((answer) => (answer.length = 0)),
    /** Whether the database sent these words. */
    sent: (words: string) => answers.some((answer) => Buffer.concat(answer).includes(words)),
    close: () => {
      sockets.forEach((socket) => socket.destroy());
      tap.close();
    },
  };
}

let database: Awaited<ReturnType<typeof tapDatabase>>;
let server: ChildProcess;
let origin: string;

test.beforeAll(async () => {
  database = await tapDatabase();
  const port = await freePort();
  origin = `http://localhost:${port}`;
  const next = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  let errors = "";
  server = spawn(process.execPath, [next, "start", "--hostname", "localhost", "--port", String(port)], {
    env: { ...process.env, NODE_ENV: "production", DATABASE_URL: database.url },
    stdio: ["ignore", "ignore", "pipe"],
  });
  server.stderr?.on("data", (chunk) => (errors += chunk));
  await expect
    .poll(() => (server.exitCode === null ? fetch(`${origin}/login`).then(({ status }) => status, () => "starting") : `exited: ${errors}`), { timeout: 30_000 })
    .toBe(200);
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  database?.close();
});

test("no list of tasks reads their whole descriptions, nor tasks it doesn't show", async ({ page }) => {
  test.setTimeout(120_000);
  // The account and its tasks come from the main server; the cookie opens both, since they differ only by port.
  await signUpAndLogIn(page, "List reader");
  const create = async (url: string, data: Record<string, unknown>) => {
    const response = await page.request.post(url, { data });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()) as { id: string };
  };
  const [title, undated, start, end] = ["Due today", "No due date", "Starting", "Ending"].map(uniqueName);
  const { id: projectId } = await create("/api/projects", { name: uniqueName("List reads") });
  const dueDate = await page.evaluate(() => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });
  const task = await create("/api/tasks", { title, projectId, dueDate, description: `${start} ${"and so on, for a long while. ".repeat(200)}${end}` });
  const other = await create("/api/tasks", { title: undated, projectId });

  /** What the database sends of the two tasks until the page shows the first and is quiet. */
  const read = async (act: () => Promise<unknown>, shown = page.getByText(title)) => {
    database.forget();
    await act();
    await expect(shown.filter({ visible: true }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(database.sent(title), `the task came through the tap for ${page.url()}`).toBe(true);
    return { description: database.sent(end) ? "whole" : database.sent(start) ? "start" : "none", undated: database.sent(undated) };
  };
  const open = (url: string) => () => page.goto(`${origin}${url}`);
  const titleField = page.getByRole("textbox", { name: "Title", exact: true });

  // Its own page reads all of it, which shows that the tap hears a whole description.
  expect(await read(open(`/tasks/${task.id}`), titleField)).toMatchObject({ description: "whole" });

  const lists: Record<string, Awaited<ReturnType<typeof read>>> = {
    Tasks: await read(open("/tasks")),
    Boards: await read(open("/board")),
    "A project's board": await read(open(`/projects/${projectId}/board`)),
    "A project's page": await read(open(`/projects/${projectId}`)),
    Calendar: await read(open("/events/calendar")),
    "Calendar, opened for a task": await read(open(`/events/calendar?task=${other.id}`)),
    Events: await read(open("/events")),
    Roadmap: await read(open("/roadmap")),
    Today: await read(open("/today")),
    Home: await read(open("/")),
  };
  // Its field takes typing once the page listens.
  await open(`/tasks/${other.id}`)();
  await expect(titleField).toBeEditable();
  await page.waitForLoadState("networkidle");
  lists["A task's blockers to choose from"] = await read(() => page.getByRole("button", { name: "Add a task", exact: true }).click(), page.getByRole("option", { name: title }));

  expect(lists).toEqual({
    Tasks: { description: "start", undated: true },
    Boards: { description: "start", undated: true },
    "A project's board": { description: "start", undated: true },
    "A project's page": { description: "start", undated: true },
    Calendar: { description: "none", undated: false },
    "Calendar, opened for a task": { description: "none", undated: true },
    Events: { description: "none", undated: false },
    Roadmap: { description: "none", undated: false },
    Today: { description: "none", undated: true },
    Home: { description: "none", undated: true },
    "A task's blockers to choose from": { description: "none", undated: true },
  });
});
