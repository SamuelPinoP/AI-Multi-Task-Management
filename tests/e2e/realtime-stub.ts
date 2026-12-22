import { createHash } from "node:crypto";
import http from "node:http";
import type { Duplex } from "node:stream";
import {
  HELLO_MESSAGE,
  hintMessage,
  NOTIFY_SIGNATURE_HEADER,
  PING,
  PONG,
  readNotifyCall,
  verifyLiveToken,
  verifyNotify,
} from "../../src/lib/realtime-protocol";

/**
 * Playwright global setup: a stand-in for the live-updates Worker (#496, `realtime/`), so no test reaches
 * Cloudflare. It speaks the same protocol, from the same module (src/lib/realtime-protocol.ts): tokens on
 * /connect, signed calls on /notify, hello, hints, and "pong" for each "ping". The app reaches it through
 * REALTIME_URL, set by scripts/run-playwright-e2e.mjs and playwright.config.ts to http://127.0.0.1:<E2E port + 1002>,
 * with REALTIME_SECRET set to REALTIME_E2E_SECRET.
 *
 * For tests, by user ID (each test signs up its own people, so tests running at once don't meet):
 * - POST /test/refuse?user=<id>&on=1 refuses that person's sockets as a Worker that's down would, closing any
 *   open one; on=0 lets them connect again.
 * - GET /test/attempts?user=<id> counts their attempts to connect, and GET /test/sockets?user=<id> their open sockets.
 * - GET /test/notified?user=<id> counts the hints the app sent for them, whether or not they had a socket open.
 */
export const REALTIME_E2E_SECRET = "e2e-realtime-secret-not-a-real-secret-0123";

export function realtimeStubPort() {
  return Number(process.env.E2E_PORT || "3100") + 1002;
}

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A frame from the server: unmasked, as RFC 6455 has it. */
function frame(opcode: number, payload: Buffer) {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

const textFrame = (text: string) => frame(0x1, Buffer.from(text));

/** Whole frames from a browser (masked), and what's left of a frame still arriving. */
function readFrames(buffer: Buffer) {
  const frames: { opcode: number; payload: Buffer }[] = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const opcode = buffer[offset] & 0x0f;
    const masked = (buffer[offset + 1] & 0x80) !== 0;
    let length = buffer[offset + 1] & 0x7f;
    let at = offset + 2;
    if (length === 126) {
      if (buffer.length < at + 2) break;
      length = buffer.readUInt16BE(at);
      at += 2;
    } else if (length === 127) {
      if (buffer.length < at + 8) break;
      length = Number(buffer.readBigUInt64BE(at));
      at += 8;
    }
    if (buffer.length < at + (masked ? 4 : 0) + length) break;
    const mask = masked ? buffer.subarray(at, at + 4) : null;
    if (masked) at += 4;
    const payload = Buffer.from(buffer.subarray(at, at + length));
    if (mask) for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
    frames.push({ opcode, payload });
    offset = at + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

export default async function globalSetup() {
  const sockets = new Map<string, Set<Duplex>>();
  const attempts = new Map<string, number>();
  const notified = new Map<string, number>();
  const refused = new Set<string>();

  const openSockets = (userId: string) => sockets.get(userId) ?? new Set<Duplex>();
  const close = (socket: Duplex, code = 1001) => {
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code);
    socket.end(frame(0x8, payload));
  };

  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://stub");
      const user = url.searchParams.get("user") ?? "";
      const json = (status: number, body: unknown) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (url.pathname === "/notify" && request.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks).toString("utf8");
        const signature = request.headers[NOTIFY_SIGNATURE_HEADER];
        if (!(await verifyNotify(REALTIME_E2E_SECRET, typeof signature === "string" ? signature : null, body, Date.now()))) {
          return json(401, { error: "Not signed" });
        }
        const call = readNotifyCall(body);
        if (!call) return json(400, { error: "Not a notify call" });
        const message = textFrame(hintMessage(call.hint));
        let sent = 0;
        for (const userId of call.to) {
          notified.set(userId, (notified.get(userId) ?? 0) + 1);
          for (const socket of openSockets(userId)) socket.write(message);
          sent += 1;
        }
        return json(202, { sent });
      }
      if (url.pathname === "/test/refuse" && request.method === "POST") {
        if (url.searchParams.get("on") === "1") {
          refused.add(user);
          for (const socket of openSockets(user)) close(socket);
        } else {
          refused.delete(user);
        }
        return json(200, { refused: refused.has(user) });
      }
      if (url.pathname === "/test/attempts") return json(200, { attempts: attempts.get(user) ?? 0 });
      if (url.pathname === "/test/notified") return json(200, { hints: notified.get(user) ?? 0 });
      if (url.pathname === "/test/sockets") return json(200, { open: openSockets(user).size });
      return json(404, { error: "Not found" });
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });

  server.on("upgrade", (request, socket) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://stub");
      const userId = url.pathname === "/connect" ? await verifyLiveToken(REALTIME_E2E_SECRET, url.searchParams.get("token") ?? "", Date.now()) : null;
      if (!userId) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      attempts.set(userId, (attempts.get(userId) ?? 0) + 1);
      if (refused.has(userId)) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        return;
      }
      const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}${WEBSOCKET_GUID}`).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const own = openSockets(userId);
      sockets.set(userId, own.add(socket));
      socket.write(textFrame(HELLO_MESSAGE));
      let pending = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        const { frames, rest } = readFrames(Buffer.concat([pending, chunk]));
        pending = Buffer.from(rest);
        for (const { opcode, payload } of frames) {
          if (opcode === 0x1 && payload.toString("utf8") === PING) socket.write(textFrame(PONG));
          else if (opcode === 0x9) socket.write(frame(0xa, payload));
          else if (opcode === 0x8) socket.end(frame(0x8, payload.subarray(0, 2)));
        }
      });
      const forget = () => own.delete(socket);
      socket.on("close", forget);
      socket.on("error", forget);
    })().catch(() => socket.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(realtimeStubPort(), "127.0.0.1", resolve);
  });
  return async () => {
    for (const own of sockets.values()) for (const socket of own) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}
