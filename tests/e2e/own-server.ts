import { expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net, { type AddressInfo } from "node:net";
import path from "node:path";

// A second server on the same build and database, for what the shared one can't show: what the database sends for a page,
// or what a page does without it. A session from the shared server opens this one too, since they differ only by port.

/** A port that's free right now. */
async function freePort() {
  const server = net.createServer().listen(0, "localhost");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

/** A way to the database that keeps what it answers, one list for each connection, and that can be cut. */
export async function tapDatabase() {
  const target = new URL(process.env.DATABASE_URL!);
  const answers: Buffer[][] = [];
  const sockets = new Set<net.Socket>();
  let isCut = false;
  const tap = net.createServer((app) => {
    if (isCut) return void app.destroy();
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
    /** The database can't be reached, until `mend()`. */
    cut: () => {
      isCut = true;
      sockets.forEach((socket) => socket.destroy());
    },
    mend: () => (isCut = false),
    close: () => {
      sockets.forEach((socket) => socket.destroy());
      tap.close();
    },
  };
}

/** Starts the server on that way to the database, and waits until it answers. */
export async function startServer(databaseUrl: string) {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const next = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  let errors = "";
  const server = spawn(process.execPath, [next, "start", "--hostname", "localhost", "--port", String(port)], {
    env: { ...process.env, NODE_ENV: "production", DATABASE_URL: databaseUrl },
    stdio: ["ignore", "ignore", "pipe"],
  });
  server.stderr?.on("data", (chunk) => (errors += chunk));
  await expect
    .poll(() => (server.exitCode === null ? fetch(`${origin}/login`).then(({ status }) => status, () => "starting") : `exited: ${errors}`), { timeout: 30_000 })
    .toBe(200);
  return {
    origin,
    stop: async () => {
      if (server.exitCode !== null) return;
      server.kill();
      await once(server, "exit");
    },
  };
}
