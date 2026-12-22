import { expect, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext } from "@playwright/test";
import { AI_NOTICE_VERSION } from "../../src/lib/ai/notice";
import { queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";
import { connectPhone, phoneToken, serverOrigin, type Phone } from "./phone";
import { realtimeStubPort } from "./realtime-stub";

// The assistant for the Android app (#715): the requests the phone sends (SamuelPinoP/Multi, AssistantServer.kt)
// to /api/mobile/agent, with a token this test mints as sign-in stores them (./phone.ts). The server's fake model
// (src/lib/ai/providers/fake.ts) calls every tool a message names, with the JSON after each name, says what each
// one found or proposed, and waits for the person to go away on "[hang]". What the routes share with the web's is
// in src/lib/ai/agent-api.ts; agent-chat.spec.ts and agent-proposals.spec.ts test it from the browser.

type ChatEvent = { type: string } & Record<string, unknown>;
type Proposal = { id: string; state: string; steps: Array<Record<string, unknown>>; applied: number[]; error: string | null };
type Allowance = { user: { used: number } };

const AGENT = "/api/mobile/agent";
const READ_ONLY = "AI Multi lets this app only read. Disconnect it on AI Multi and connect it again to make changes here.";

const contexts: BrowserContext[] = [];
test.afterAll(async () => Promise.all(contexts.map((context) => context.close())));

/**
 * A new account, signed in on a browser of its own, with a phone connected to it. The phone's requests go
 * through `request`, which has no cookies: like the app, it has only its token.
 */
async function account(browser: Browser, request: APIRequestContext, label: string, { agree = true, scopes = ["read", "write"] } = {}) {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  await signUpAndLogIn(page, label);
  const phone = await connectPhone(page, request, scopes);
  if (agree) expect((await call(phone, "POST", "/notice", { version: AI_NOTICE_VERSION })).status()).toBe(200);
  return { page, web: context.request, phone };
}

/** One request as the app sends it: its token as a bearer token, JSON in and out. */
function call(phone: Phone, method: "GET" | "POST" | "DELETE", path: string, data?: unknown) {
  return phone.request.fetch(`${AGENT}${path}`, {
    method,
    headers: { authorization: `Bearer ${phone.token}` },
    ...(data === undefined ? {} : { data }),
  });
}

/** How many of the person's browsers hear of changes at once (#496), from the live-updates Worker's stand-in (./realtime-stub.ts). */
async function openSockets(userId: string) {
  const response = await fetch(`http://127.0.0.1:${realtimeStubPort()}/test/sockets?user=${userId}`);
  return ((await response.json()) as { open: number }).open;
}

async function json<T>(response: APIResponse, status = 200): Promise<T> {
  const text = await response.text();
  expect(response.status(), `${response.url()}: ${text}`).toBe(status);
  return JSON.parse(text) as T;
}

function lines(body: string) {
  return body
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ChatEvent);
}

/** Asks as the phone does and reads the whole answer, a JSON event a line. */
async function ask(phone: Phone, message: string, { chatId, timeZone = "America/New_York" }: { chatId?: string; timeZone?: string } = {}) {
  const response = await call(phone, "POST", "/chat", { message, timeZone, ...(chatId ? { chatId } : {}) });
  const body = await response.text();
  expect(response.status(), body).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/x-ndjson");
  return lines(body);
}

const answerText = (events: ChatEvent[]) =>
  events
    .filter((event) => event.type === "text")
    .map((event) => event.text)
    .join("");

const doneChat = (events: ChatEvent[]) => {
  const done = events.at(-1) as ChatEvent & { chat: { id: string; title: string } | null };
  expect(done.type, JSON.stringify(events)).toBe("done");
  return done.chat!;
};

function proposalIn(events: ChatEvent[]) {
  const found = events.filter((event) => event.type === "proposal");
  expect(found, JSON.stringify(events)).toHaveLength(1);
  return (found[0] as ChatEvent & { proposal: Proposal }).proposal;
}

/** A message the fake model reads as these tool calls, in order. */
const calls = (...named: Array<[string, Record<string, unknown>]>) => named.map(([name, args]) => `${name} ${JSON.stringify(args)}`).join(" ");

/** Today's date in a time zone, as tasks store due dates. */
const todayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

test("only the app's own tokens reach the assistant: not the browser's session, nor an AI app's token", async ({ browser, request }) => {
  const { web, phone } = await account(browser, request, "Phone token");

  const bare = await phone.request.get(`${AGENT}/chats`);
  expect(bare.status()).toBe(401);
  expect(bare.headers()["www-authenticate"]).toMatch(/^Bearer realm="AI Multi"/);
  // The browser is signed in, but the app's API takes no cookies.
  expect((await web.get(`${AGENT}/chats`)).status()).toBe(401);
  expect((await web.post(`${AGENT}/chat`, { data: { message: "Hello", timeZone: "UTC" } })).status()).toBe(401);
  // A token for the same grant, bound to the MCP endpoint as AI apps' are.
  const resource = `${await serverOrigin(request)}/api/mcp`;
  const mcpToken = phoneToken({ userId: phone.userId, grantId: phone.grantId, clientId: phone.clientId, scopes: ["read", "write"], resource });
  expect((await call({ ...phone, token: mcpToken }, "GET", "/chats")).status()).toBe(401);

  expect(await json(await call(phone, "GET", "/chats"))).toEqual({ chats: [] });
});

test("until the person agrees to the notice, a question gets 403 with the notice and reaches no model; an old version gets 409 with today's", async ({ browser, request }) => {
  const { web, phone } = await account(browser, request, "Phone notice", { agree: false });

  const refused = await json<{ error: string; code: string; notice: Record<string, unknown> }>(await call(phone, "POST", "/chat", { message: "What's due today?", timeZone: "UTC" }), 403);
  expect(refused.code).toBe("notice_required");
  expect(refused.notice).toEqual({
    version: AI_NOTICE_VERSION,
    title: expect.any(String),
    paragraphs: [expect.stringContaining("Google Gemini"), expect.any(String)],
    privacyUrl: expect.stringMatching(/^https?:\/\/[^/]+\/privacy#ai$/),
  });
  const runs = await queryDatabase(`SELECT 1 FROM "AgentRun" WHERE "userId" = $1`, [phone.userId]);
  expect(runs.rowCount, "nothing went to a model").toBe(0);

  const outdated = await json<{ notice: { version: string } }>(await call(phone, "POST", "/notice", { version: "2026-01-01" }), 409);
  expect(outdated.notice.version).toBe(AI_NOTICE_VERSION);
  expect(await json(await call(phone, "POST", "/notice", { version: AI_NOTICE_VERSION }))).toMatchObject({ accepted: true, version: AI_NOTICE_VERSION });

  // The agreement is the person's: the web's chat needs none of its own now.
  expect(await json(await web.get("/api/agent/status"))).toMatchObject({ noticeAccepted: true });
  const events = await ask(phone, "What's due today?");
  expect(events[0]).toMatchObject({ type: "start", mode: "agent" });
  expect(answerText(events)).toBe("You asked: What's due today?");
});

test("the phone's time zone decides what today is, and one that isn't a time zone gets 400", async ({ browser, request }) => {
  const { web, phone } = await account(browser, request, "Phone zone");
  // A day apart, always: Kiritimati is 14 hours ahead of UTC, Pago Pago 11 behind.
  const ahead = uniqueName("Due in Kiritimati");
  const behind = uniqueName("Due in Pago Pago");
  for (const [title, zone] of [[ahead, "Pacific/Kiritimati"], [behind, "Pacific/Pago_Pago"]]) {
    expect((await web.post("/api/tasks", { data: { title, dueDate: todayIn(zone) } })).status()).toBe(201);
  }

  const dueToday = calls(["list_open_tasks", { due: "today" }]);
  const there = answerText(await ask(phone, dueToday, { timeZone: "Pacific/Kiritimati" }));
  expect(there).toContain(ahead);
  expect(there).not.toContain(behind);
  const here = answerText(await ask(phone, dueToday, { timeZone: "Pacific/Pago_Pago" }));
  expect(here).toContain(behind);
  expect(here).not.toContain(ahead);

  for (const timeZone of ["Mars/Olympus_Mons", "", undefined]) {
    const refused = await json<{ error: string }>(await call(phone, "POST", "/chat", { message: "Hello", timeZone }), 400);
    expect(refused.error, String(timeZone)).toBe("Send the phone's time zone, such as America/New_York.");
  }
});

test("chats and the daily allowance are the person's on the phone and the web; another person's chat is gone", async ({ browser, request }) => {
  const { web, phone } = await account(browser, request, "Phone chats");
  const { phone: stranger } = await account(browser, request, "Phone stranger");

  // The web asks first: the phone's answer counts on from there.
  const fromWeb = lines(await (await web.post("/api/agent/chat", { data: { message: "Hello from the web" } })).text());
  const usedOnWeb = (fromWeb.at(-1) as ChatEvent & { allowance: Allowance }).allowance.user.used;
  expect(usedOnWeb).toBeGreaterThan(0);
  const first = await ask(phone, "Hello from the phone");
  expect((first[0] as ChatEvent & { allowance: Allowance }).allowance.user.used).toBe(usedOnWeb);
  const chat = doneChat(first);

  // The phone's chat is on the web, and the web's on the phone.
  const onWeb = await json<{ chats: Array<{ id: string; title: string }> }>(await web.get("/api/agent/chats"));
  expect(onWeb.chats.map((item) => item.id)).toContain(chat.id);
  const onPhone = await json<{ chats: Array<{ id: string; title: string }> }>(await call(phone, "GET", "/chats"));
  expect(onPhone.chats.map((item) => item.title)).toEqual(onWeb.chats.map((item) => item.title));

  // Continued on the web, then opened on the phone: one chat, both exchanges.
  expect((await web.post("/api/agent/chat", { data: { message: "And again from the web", chatId: chat.id } })).status()).toBe(200);
  const opened = await json<{ id: string; messages: Array<{ role: string; content: string; proposal: unknown }> }>(await call(phone, "GET", `/chats/${chat.id}`));
  expect(opened.messages.map((message) => [message.role, message.content])).toEqual([
    ["USER", "Hello from the phone"],
    ["ASSISTANT", "You asked: Hello from the phone"],
    ["USER", "And again from the web"],
    ["ASSISTANT", "You asked: And again from the web"],
  ]);
  expect(opened.messages[1].proposal).toBeNull();

  expect(await json(await call(phone, "POST", `/chats/${chat.id}`, { title: "Renamed on the phone" }))).toMatchObject({ id: chat.id, title: "Renamed on the phone" });
  expect((await json<{ chats: Array<{ title: string }> }>(await web.get("/api/agent/chats"))).chats.map((item) => item.title)).toContain("Renamed on the phone");

  // Someone else's phone gets what a missing chat gets: 404 with words, which the app reads as "gone".
  for (const [method, data] of [["GET", undefined], ["POST", { title: "Mine now" }], ["DELETE", undefined]] as const) {
    expect((await json<{ error: string }>(await call(stranger, method, `/chats/${chat.id}`, data), 404)).error, method).toBeTruthy();
  }
  expect((await json<{ error: string }>(await call(stranger, "POST", "/chat", { message: "Hello", chatId: chat.id, timeZone: "UTC" }), 404)).error).toBeTruthy();

  expect(await json(await call(phone, "DELETE", `/chats/${chat.id}`))).toEqual({ deleted: true });
  expect((await json<{ error: string }>(await call(phone, "GET", `/chats/${chat.id}`), 404)).error).toBeTruthy();
});

test("Apply needs a phone that may make changes: what it applies is the person's and reaches the phone by sync; Cancel needs no more than reading", async ({ browser, request }) => {
  const { page, phone } = await account(browser, request, "Phone apply");
  const reader = await connectPhone(page, request, ["read"]);
  const { phone: stranger } = await account(browser, request, "Phone outsider");

  const title = uniqueName("Book the ferry");
  const proposal = proposalIn(await ask(reader, calls(["create_task", { title, estimate: { size: "30 min", reason: "One booking online." } }])));
  expect(proposal).toMatchObject({ state: "pending", steps: [{ kind: "create_task", title }] });

  // A connection that may only read asks and reads, but doesn't apply; nothing changes.
  expect(await json(await call(reader, "POST", `/proposals/${proposal.id}/apply`, { steps: [0] }), 403)).toEqual({ error: READ_ONLY });
  // Another person's proposal is gone, with words.
  expect(await json(await call(stranger, "POST", `/proposals/${proposal.id}/apply`, { steps: [0] }), 404)).toMatchObject({ error: expect.any(String), proposal: null });
  expect(await json(await call(stranger, "POST", `/proposals/${proposal.id}/cancel`), 404)).toMatchObject({ error: expect.any(String), proposal: null });
  const before = await queryDatabase(`SELECT 1 FROM "Task" WHERE "userId" = $1 AND title = $2`, [phone.userId, title]);
  expect(before.rowCount).toBe(0);

  await page.goto("/tasks");
  await expect.poll(() => openSockets(phone.userId)).toBe(1);
  const applied = await json<{ proposal: Proposal }>(await call(phone, "POST", `/proposals/${proposal.id}/apply`, { steps: [0] }));
  expect(applied.proposal).toMatchObject({ id: proposal.id, state: "applied", applied: [0] });
  // It shows on the person's open page at once, though nobody else sees it (#744).
  await expect(page.getByRole("button", { name: `Mark done: ${title}` })).toBeVisible({ timeout: 3_000 });
  // Too late: it answers with the proposal, which says what became of it.
  expect(await json(await call(phone, "POST", `/proposals/${proposal.id}/apply`, { steps: [0] }), 409)).toMatchObject({ proposal: { state: "applied" } });

  const synced = await json<{ items: Array<{ kind: string; fields: { title?: string } | null }> }>(
    await phone.request.post("/api/mobile/sync", { headers: { authorization: `Bearer ${phone.token}` }, data: { account: phone.userId, cursor: null, changes: [] } }),
  );
  expect(synced.items.filter((item) => item.kind === "task").map((item) => item.fields?.title)).toContain(title);

  const second = proposalIn(await ask(phone, calls(["create_task", { title: uniqueName("Pack"), estimate: { size: "15 min", reason: "A bag." } }])));
  expect(await json(await call(reader, "POST", `/proposals/${second.id}/cancel`))).toMatchObject({ proposal: { id: second.id, state: "cancelled" } });
});

test("when the phone drops the connection, the answer stops and nothing is stored", async ({ browser, request, baseURL }) => {
  const { phone } = await account(browser, request, "Phone gone");
  const leave = new AbortController();
  const response = await fetch(new URL(`${AGENT}/chat`, baseURL), {
    method: "POST",
    headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" },
    body: JSON.stringify({ message: "[hang] Take your time", timeZone: "UTC" }),
    signal: leave.signal,
  });
  expect(response.status).toBe(200);
  const first = await response.body!.getReader().read();
  expect(new TextDecoder().decode(first.value)).toContain('"type":"start"');
  leave.abort();

  // The fake model waits until the request is aborted: well before the agent's 30-second deadline here.
  await expect
    .poll(async () => (await queryDatabase<{ outcome: string; latencyMs: number }>(`SELECT outcome, "latencyMs" FROM "AgentRun" WHERE "userId" = $1`, [phone.userId])).rows, {
      timeout: 20_000,
    })
    .toEqual([{ outcome: "CANCELLED", latencyMs: expect.any(Number) }]);
  const run = await queryDatabase<{ latencyMs: number }>(`SELECT "latencyMs" FROM "AgentRun" WHERE "userId" = $1`, [phone.userId]);
  expect(run.rows[0].latencyMs).toBeLessThan(20_000);
  const chats = await queryDatabase(`SELECT 1 FROM "AgentChat" WHERE "userId" = $1`, [phone.userId]);
  expect(chats.rowCount, "a question without a whole answer isn't stored").toBe(0);
});
