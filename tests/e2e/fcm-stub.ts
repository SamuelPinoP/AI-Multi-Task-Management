import http from "node:http";
import { CHANGED, CHAT, FCM_SCOPE } from "../../src/lib/mobile/push-core";

/**
 * Playwright global setup: a stand-in for Firebase Cloud Messaging (#689), so no test reaches Google. The e2e server
 * gets a service account whose key is made for each run (scripts/e2e-firebase.mjs), with this server's /token as its
 * token endpoint and this server as FCM_API_URL, on the E2E port + 1003.
 *
 * - POST /token takes the service account's signed request (RFC 7523) as Google does, checks what it asks for, and
 *   gives out an access token.
 * - POST /v1/projects/<project>/messages:send takes a message with a token it gave out, checks that it's exactly the
 *   app's "changed" message, or the one about a new chat message (#746), and keeps it; an address a test marked gone
 *   gets Firebase's 404 UNREGISTERED.
 *
 * For tests, by address (each test makes its own, so tests running at once don't meet):
 * - GET /test/messages?fid=<address> lists the messages that address got, oldest first: when each came, its type,
 *   and for a chat's its project. `&type=chat` lists only those of a type.
 * - POST /test/gone?fid=<address> makes Firebase answer that the address is no longer registered.
 */
export function fcmStubUrl() {
  return `http://127.0.0.1:${Number(process.env.E2E_PORT || "3100") + 1003}`;
}

const PROJECT = "e2e-firebase";

export type PhoneMessage = { at: number; type: string; projectId?: string };

/** What the message says, or null when it isn't one of the app's, to the letter: no notification, nothing of what changed or was written. */
function dataOf(fid: string, body: string): Omit<PhoneMessage, "at"> | null {
  if (body === JSON.stringify({ message: { fid, data: { type: CHANGED }, android: { collapse_key: CHANGED } } })) return { type: CHANGED };
  const projectId = String(JSON.parse(body).message.data?.projectId);
  if (body === JSON.stringify({ message: { fid, data: { type: CHAT, projectId }, android: { priority: "high" } } })) return { type: CHAT, projectId };
  return null;
}

function claimsOf(assertion: string | null) {
  const [header, claims, signature] = (assertion ?? "").split(".");
  if (!header || !claims || !signature) return null;
  try {
    const parsed = { header: JSON.parse(Buffer.from(header, "base64url").toString()), claims: JSON.parse(Buffer.from(claims, "base64url").toString()) };
    return parsed.header?.alg === "RS256" ? (parsed.claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export default async function globalSetup() {
  const tokens = new Set<string>();
  const messages = new Map<string, PhoneMessage[]>();
  const gone = new Set<string>();
  const origin = fcmStubUrl();

  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", origin);
      const json = (status: number, body: unknown) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
      };
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks).toString("utf8");

      if (url.pathname === "/token" && request.method === "POST") {
        const form = new URLSearchParams(body);
        const claims = claimsOf(form.get("assertion"));
        const now = Date.now() / 1000;
        const valid =
          form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" &&
          claims !== null &&
          claims.scope === FCM_SCOPE &&
          claims.aud === `${origin}/token` &&
          claims.iss === `push@${PROJECT}.iam.gserviceaccount.com` &&
          typeof claims.exp === "number" &&
          claims.exp > now;
        if (!valid) return json(400, { error: "invalid_grant" });
        const token = `e2e-fcm-token-${tokens.size + 1}`;
        tokens.add(token);
        return json(200, { access_token: token, expires_in: 3599, token_type: "Bearer" });
      }

      if (url.pathname === `/v1/projects/${PROJECT}/messages:send` && request.method === "POST") {
        const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
        if (!token || !tokens.has(token)) return json(401, { error: { code: 401, status: "UNAUTHENTICATED", details: [] } });
        let sent: { message?: { fid?: unknown } } | null = null;
        try {
          sent = JSON.parse(body);
        } catch {}
        const fid = sent?.message?.fid;
        // The app's messages (its ARCHITECTURE.md, "Push messages"), and nothing else.
        const data = typeof fid === "string" ? dataOf(fid, body) : null;
        if (typeof fid !== "string" || !data) {
          return json(400, { error: { code: 400, status: "INVALID_ARGUMENT", details: [{ "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: [{ field: "message" }] }] } });
        }
        if (gone.has(fid)) {
          return json(404, { error: { code: 404, status: "NOT_FOUND", details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }] } });
        }
        messages.set(fid, [...(messages.get(fid) ?? []), { at: Date.now(), ...data }]);
        return json(200, { name: `projects/${PROJECT}/messages/${messages.get(fid)!.length}` });
      }

      const fid = url.searchParams.get("fid") ?? "";
      if (url.pathname === "/test/messages" && request.method === "GET") {
        const type = url.searchParams.get("type");
        return json(200, (messages.get(fid) ?? []).filter((message) => !type || message.type === type));
      }
      if (url.pathname === "/test/gone" && request.method === "POST") {
        gone.add(fid);
        return json(200, { gone: true });
      }
      json(404, { error: "Not found" });
    })().catch(() => {
      response.writeHead(500);
      response.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", () => resolve());
  });
  return async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}
