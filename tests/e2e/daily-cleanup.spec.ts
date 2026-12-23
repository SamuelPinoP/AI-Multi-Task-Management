import "dotenv/config";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { WAITING_FILES_DIR } from "./attached-files";

// Prisma's timestamps are UTC "timestamp without time zone" columns.
const UTC_NOW = `(now() AT TIME ZONE 'utc')`;
const LOCAL_UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "project-chat");

test("the daily cleanup deletes only what nobody can use any more (#132)", async ({ request }) => {
  const run = randomUUID().slice(0, 8);
  const id = (name: string) => `e2e-cleanup-${run}-${name}`;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const files: string[] = [];
  const emailHours: string[] = [];
  const sql = (text: string, values: unknown[] = []) => pool.query(text, values);
  const exists = async (table: string, column: string, value: string) =>
    ((await sql(`SELECT 1 FROM "${table}" WHERE "${column}" = $1`, [value])).rowCount ?? 0) > 0;

  const addUser = (name: string, isGuest: boolean, daysOld: number) =>
    sql(
      `INSERT INTO "User" (id, email, name, "isGuest", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, ${UTC_NOW} - make_interval(days => $5), ${UTC_NOW})`,
      [id(name), `${id(name)}@example.test`, name, isGuest, daysOld],
    );
  // Session lifetimes are relative to now, in days (negative: already expired).
  const addSession = (name: string, user: string, expiresInDays: number) =>
    sql(
      `INSERT INTO "Session" (id, token, "userId", "expiresAt") VALUES ($1, $2, $3, ${UTC_NOW} + make_interval(days => $4))`,
      [id(name), id(`${name}-token`), id(user), expiresInDays],
    );
  const addResetToken = (name: string, user: string, expiresInHours: number, used: boolean) =>
    sql(
      `INSERT INTO "PasswordResetToken" (id, "userId", "tokenHash", "expiresAt", "usedAt")
       VALUES ($1, $2, $3, ${UTC_NOW} + make_interval(hours => $4), ${used ? UTC_NOW : "NULL"})`,
      [id(name), id(user), id(`${name}-hash`), expiresInHours],
    );
  const addVerificationToken = (name: string, user: string, expiresInHours: number) =>
    sql(
      `INSERT INTO "EmailVerificationToken" (id, "userId", "tokenHash", "expiresAt")
       VALUES ($1, $2, $3, ${UTC_NOW} + make_interval(hours => $4))`,
      [id(name), id(user), id(`${name}-hash`), expiresInHours],
    );
  const addProject = (name: string, owner: string) =>
    sql(`INSERT INTO "Project" (id, name, "userId", "updatedAt") VALUES ($1, $2, $3, ${UTC_NOW})`, [id(name), name, id(owner)]);

  try {
    // A guest from 40 days ago whose session expired: nobody can open it again.
    await addUser("old-guest", true, 40);
    await addSession("old-guest-session", "old-guest", -33);
    await addProject("old-guest-project", "old-guest");
    await sql(
      `INSERT INTO "Task" (id, title, "userId", "projectId", "updatedAt") VALUES ($1, 'Guest task', $2, $3, ${UTC_NOW})`,
      [id("old-guest-task"), id("old-guest"), id("old-guest-project")],
    );
    // Pending chat uploads with a file on disk (expiry in hours from now).
    mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
    const addUpload = async (name: string, project: string, user: string, expiresInHours: number) => {
      const storageKey = `${id(name)}.txt`;
      writeFileSync(path.join(LOCAL_UPLOAD_DIR, storageKey), name);
      files.push(path.join(LOCAL_UPLOAD_DIR, storageKey));
      await sql(
        `INSERT INTO "ProjectChatAttachmentUpload"
           (id, "projectId", "userId", "fileName", "originalName", "fileType", "fileSize", url, "storageProvider", "storageKey", "expiresAt")
         VALUES ($1, $2, $3, $4, 'notes.txt', 'text/plain', 10, $5, 'LOCAL', $4, ${UTC_NOW} + make_interval(hours => $6))`,
        [id(name), id(project), id(user), storageKey, `/uploads/project-chat/${storageKey}`, expiresInHours],
      );
      return path.join(LOCAL_UPLOAD_DIR, storageKey);
    };
    // The guest's file goes with the guest, even though its upload hasn't expired.
    const guestFile = await addUpload("guest-upload", "old-guest-project", "old-guest", 1);

    // Guests that stay: one is new, one still has a valid session, one is in a real user's project.
    await addUser("new-guest", true, 2);
    await addSession("new-guest-session", "new-guest", 5);
    await addUser("signed-in-guest", true, 40);
    await addSession("signed-in-guest-session", "signed-in-guest", 2);
    await addUser("shared-guest", true, 40);
    await addSession("shared-guest-session", "shared-guest", -33);

    // A real user: expired and used things go, the rest stays.
    await addUser("member", false, 90);
    await addSession("member-expired-session", "member", -1);
    await addSession("member-session", "member", 3);
    await addResetToken("used-token", "member", 1, true);
    await addResetToken("expired-token", "member", -1, false);
    await addResetToken("live-token", "member", 1, false);
    await addVerificationToken("expired-confirmation", "member", -1);
    await addVerificationToken("live-confirmation", "member", 1);
    for (const [name, daysOld] of [["old-notification", 91], ["recent-notification", 89]] as const) {
      await sql(
        `INSERT INTO "Notification" (id, "userId", type, title, "createdAt") VALUES ($1, $2, 'MENTION', 'Hi', ${UTC_NOW} - make_interval(days => $3))`,
        [id(name), id("member"), daysOld],
      );
    }
    await addProject("member-project", "member");
    await sql(
      `INSERT INTO "ProjectMember" (id, "projectId", "userId", name, role, "updatedAt") VALUES ($1, $2, $3, 'Guest helper', 'EDITOR', ${UTC_NOW})`,
      [id("shared-membership"), id("member-project"), id("shared-guest")],
    );
    // An upload that expired two hours ago (past the one-hour grace) is removed; a pending one stays.
    const expiredFile = await addUpload("expired-upload", "member-project", "member", -2);
    const pendingFile = await addUpload("pending-upload", "member-project", "member", 1);

    await sql(
      `INSERT INTO "RateLimit" (key, "window", count, "expiresAt") VALUES ($1, 1, 1, now() - interval '1 minute'), ($2, 1, 1, now() + interval '1 hour')`,
      [id("rate-expired"), id("rate-live")],
    );

    // Hourly email counts (#286): one from 40 days ago goes, one from two hours ago stays. Any instant
    // works as the key, so each run adds a random few seconds and never collides with another.
    const addEmailCount = async (interval: string) =>
      (
        await sql(`INSERT INTO "EmailHourlyCount" (hour, sent) VALUES (${UTC_NOW} - $1::interval, 1) RETURNING hour::text AS hour`, [
          `${interval} ${Math.floor(Math.random() * 3600)} seconds`,
        ])
      ).rows[0].hour as string;
    emailHours.push(await addEmailCount("40 days"), await addEmailCount("2 hours"));
    const [oldEmailHour, recentEmailHour] = emailHours;

    // Sign-ins are kept a year: one from 400 days ago goes, one from 300 days ago stays.
    await sql(
      `INSERT INTO "SignInEvent" (id, "userId", method, "createdAt")
       VALUES ($1, $3, 'PASSWORD', ${UTC_NOW} - interval '400 days'), ($2, $3, 'PASSWORD', ${UTC_NOW} - interval '300 days')`,
      [id("old-sign-in"), id("recent-sign-in"), id("member")],
    );

    // The AI assistant's usage log (#307) is kept 90 days: a run from 91 days ago goes, one from 89 stays.
    await sql(
      `INSERT INTO "AgentRun" (id, "userId", outcome, "latencyMs", "createdAt")
       VALUES ($1, $3, 'ANSWERED', 900, ${UTC_NOW} - interval '91 days'), ($2, $3, 'ANSWERED', 900, ${UTC_NOW} - interval '89 days')`,
      [id("old-agent-run"), id("recent-agent-run"), id("member")],
    );

    // AI chats (#452) nobody opened for 90 days go with their messages; one opened 89 days ago stays,
    // however old its messages are.
    for (const [name, openedDaysAgo] of [["old-agent-chat", 91], ["recent-agent-chat", 89]] as const) {
      await sql(
        `INSERT INTO "AgentChat" (id, "userId", title, "createdAt", "updatedAt", "openedAt")
         VALUES ($1, $2, 'Plan', ${UTC_NOW} - interval '120 days', ${UTC_NOW} - interval '120 days', ${UTC_NOW} - make_interval(days => $3))`,
        [id(name), id("member"), openedDaysAgo],
      );
      await sql(
        `INSERT INTO "AgentChatMessage" (id, "chatId", role, content, "createdAt") VALUES ($1, $2, 'USER', 'Plan my week', ${UTC_NOW} - interval '120 days')`,
        [id(`${name}-message`), id(name)],
      );
    }

    // AI apps' MCP tool calls (#478) are kept 30 days: one from 31 days ago goes, one from 29 stays.
    await sql(
      `INSERT INTO "McpToolCall" (id, "userId", "clientId", tool, outcome, "durationMs", "createdAt")
       VALUES ($1, $3, 'e2e-client', 'list_open_tasks', 'OK', 40, ${UTC_NOW} - interval '31 days'),
              ($2, $3, 'e2e-client', 'list_open_tasks', 'OK', 40, ${UTC_NOW} - interval '29 days')`,
      [id("old-mcp-call"), id("recent-mcp-call"), id("member")],
    );

    // Sign-in for AI apps (#477). Codes go a day after they expire; expired refresh tokens go; a grant
    // disconnected 31 days ago goes, one disconnected 29 days ago stays; a registration from 31 days
    // ago goes once no grant uses it, while one with a grant, or from 29 days ago, stays.
    const addGrant = (name: string, clientId: string, revokedDaysAgo: number | null) =>
      sql(
        `INSERT INTO "McpGrant" (id, "userId", "clientId", "clientName", scopes, "createdAt", "revokedAt")
         VALUES ($1, $2, $3, 'E2E app', '{read}', ${UTC_NOW} - interval '60 days',
                 ${revokedDaysAgo === null ? "NULL" : `${UTC_NOW} - make_interval(days => $4)`})`,
        [id(name), id("member"), clientId, ...(revokedDaysAgo === null ? [] : [revokedDaysAgo])],
      );
    for (const [name, daysOld] of [["old-unused-client", 31], ["old-used-client", 31], ["old-disconnected-client", 31], ["new-client", 29]] as const) {
      await sql(
        `INSERT INTO "McpClient" (id, name, "redirectUris", "createdAt") VALUES ($1, 'E2E app', '{http://127.0.0.1/callback}', ${UTC_NOW} - make_interval(days => $2))`,
        [`aim_ci_${id(name)}`, daysOld],
      );
    }
    await addGrant("live-grant", `aim_ci_${id("old-used-client")}`, null);
    await addGrant("recently-disconnected-grant", `aim_ci_${id("old-disconnected-client")}`, 29);
    await addGrant("long-disconnected-grant", "https://app.example.test/client.json", 31);
    for (const [name, expiredHoursAgo] of [["old-code", 25], ["recent-code", 23]] as const) {
      await sql(
        `INSERT INTO "McpAuthorizationCode"
           (id, "codeHash", "userId", "clientId", "clientName", "clientAddress", "redirectUri", "redirectUriSent", "codeChallenge", scopes, resource, "expiresAt")
         VALUES ($1, $2, $3, 'https://app.example.test/client.json', 'E2E app', 'app.example.test', 'https://app.example.test/callback', true,
                 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', '{read}', 'http://localhost/api/mcp', ${UTC_NOW} - make_interval(hours => $4))`,
        [id(name), id(`${name}-hash`), id("member"), expiredHoursAgo],
      );
    }
    for (const [name, expiresInDays] of [["expired-refresh-token", -1], ["live-refresh-token", 1]] as const) {
      await sql(
        `INSERT INTO "McpRefreshToken" (id, "grantId", "tokenHash", scopes, resource, "expiresAt")
         VALUES ($1, $2, $3, '{read}', 'http://localhost/api/mcp', ${UTC_NOW} + make_interval(days => $4))`,
        [id(name), id("live-grant"), id(`${name}-hash`), expiresInDays],
      );
    }

    // Phones that keep attached files (#748): one whose connection ran out goes, and one that can still come back stays.
    await addGrant("run-out-grant", "io.example.test.phone", null);
    await sql(
      `INSERT INTO "McpRefreshToken" (id, "grantId", "tokenHash", scopes, resource, "expiresAt") VALUES ($1, $2, $3, '{read}', 'http://localhost/api/mobile', ${UTC_NOW} - interval '1 day')`,
      [id("run-out-refresh-token"), id("run-out-grant"), id("run-out-refresh-token-hash")],
    );
    for (const [name, grant] of [["run-out-phone", "run-out-grant"], ["live-phone", "live-grant"]] as const) {
      await sql(`INSERT INTO "Device" (id, "userId", "grantId") VALUES ($1, $2, $3)`, [id(name), id("member"), id(grant)]);
    }

    // The Android app's Google sign-in nonces (#725): one that expired goes, one still valid stays.
    for (const [name, expiresInMinutes] of [["expired-nonce", -1], ["live-nonce", 4]] as const) {
      await sql(`INSERT INTO "GoogleSignInNonce" ("nonceHash", "expiresAt") VALUES ($1, ${UTC_NOW} + make_interval(mins => $2))`, [id(name), expiresInMinutes]);
    }

    // Attached files on their way to other devices (#743). One that waited almost a week goes, and so do one whose
    // attachment was deleted and one a device stopped sending two hours ago. What a device is sending now stays, and so
    // does a day-old file that a signed-in device still needs: the member's session above has checked in nowhere.
    mkdirSync(WAITING_FILES_DIR, { recursive: true });
    await sql(`INSERT INTO "Note" (id, title, content, "userId", "updatedAt") VALUES ($1, 'Trip', '', $2, ${UTC_NOW})`, [id("note"), id("member")]);
    const addWaitingFile = async (name: string, { attached = true, storedHoursAgo, sendByHours }: { attached?: boolean; storedHoursAgo?: number; sendByHours: number }) => {
      if (attached) {
        await sql(
          `INSERT INTO "Attachment" (id, "userId", "noteId", name, type, size, checksum) VALUES ($1, $2, $3, 'trip.txt', 'text/plain', 4, repeat('0', 64))`,
          [id(name), id("member"), id("note")],
        );
      }
      await sql(
        `INSERT INTO "WaitingFile" (key, "attachmentId", size, "userId", "sendBy", "storedAt")
         VALUES ($1, $2, 4, $3, ${UTC_NOW} + make_interval(hours => $4), ${storedHoursAgo === undefined ? "NULL" : `${UTC_NOW} - make_interval(hours => $5)`})`,
        [`waiting-files/${id(name)}`, attached ? id(name) : null, id("member"), sendByHours, ...(storedHoursAgo === undefined ? [] : [storedHoursAgo])],
      );
      const onDisk = path.join(WAITING_FILES_DIR, id(name));
      writeFileSync(onDisk, "trip");
      files.push(onDisk);
      return onDisk;
    };
    const waitingFiles = {
      old: await addWaitingFile("waited-long", { storedHoursAgo: 6 * 24, sendByHours: -6 * 24 }),
      orphan: await addWaitingFile("waiting-orphan", { attached: false, storedHoursAgo: 1, sendByHours: 0 }),
      unfinished: await addWaitingFile("never-sent", { sendByHours: -2 }),
      sending: await addWaitingFile("being-sent", { sendByHours: 1 }),
      needed: await addWaitingFile("still-needed", { storedHoursAgo: 24, sendByHours: -24 }),
    };

    // What changed in a project's chat (#746) is kept a day longer than the 90 days the Android app can ask about.
    for (const [name, daysOld] of [["old-chat-change", 92], ["recent-chat-change", 90]] as const) {
      await sql(`INSERT INTO "ProjectChatChange" ("projectId", "messageId", at) VALUES ($1, $2, ${UTC_NOW} - make_interval(days => $3))`, [id("member-project"), id(name), daysOld]);
    }

    // The GitHub repositories someone could connect (#487) last an hour: an expired list goes, a live one stays.
    await addUser("picking-member", false, 1);
    for (const [user, expiresInMinutes] of [["member", -1], ["picking-member", 30]] as const) {
      await sql(`INSERT INTO "GithubRepositoryList" ("userId", repositories, "expiresAt") VALUES ($1, '[]', ${UTC_NOW} + make_interval(mins => $2))`, [
        id(user),
        expiresInMinutes,
      ]);
    }

    const response = await request.get("/api/cron/cleanup");
    expect(response.ok(), await response.text()).toBe(true);
    const result = (await response.json()) as Record<string, number>;
    expect(result.guests).toBeGreaterThanOrEqual(1);
    expect(result.uploads).toBeGreaterThanOrEqual(1);
    expect(result.emailCounts).toBeGreaterThanOrEqual(1);
    expect(await exists("EmailHourlyCount", "hour", oldEmailHour)).toBe(false);
    expect(await exists("EmailHourlyCount", "hour", recentEmailHour)).toBe(true);
    expect(result.signIns).toBeGreaterThanOrEqual(1);
    expect(await exists("SignInEvent", "id", id("old-sign-in"))).toBe(false);
    expect(await exists("SignInEvent", "id", id("recent-sign-in"))).toBe(true);
    expect(result.agentRuns).toBeGreaterThanOrEqual(1);
    expect(await exists("AgentRun", "id", id("old-agent-run"))).toBe(false);
    expect(await exists("AgentRun", "id", id("recent-agent-run"))).toBe(true);
    expect(result.agentChats).toBeGreaterThanOrEqual(1);
    expect(await exists("AgentChat", "id", id("old-agent-chat"))).toBe(false);
    expect(await exists("AgentChatMessage", "id", id("old-agent-chat-message"))).toBe(false);
    expect(await exists("AgentChat", "id", id("recent-agent-chat"))).toBe(true);
    expect(await exists("AgentChatMessage", "id", id("recent-agent-chat-message"))).toBe(true);
    expect(result.mcpToolCalls).toBeGreaterThanOrEqual(1);
    expect(await exists("McpToolCall", "id", id("old-mcp-call"))).toBe(false);
    expect(await exists("McpToolCall", "id", id("recent-mcp-call"))).toBe(true);
    expect(result.mcpCodes).toBeGreaterThanOrEqual(1);
    expect(await exists("McpAuthorizationCode", "id", id("old-code"))).toBe(false);
    expect(await exists("McpAuthorizationCode", "id", id("recent-code"))).toBe(true);
    expect(result.googleSignInNonces).toBeGreaterThanOrEqual(1);
    expect(await exists("GoogleSignInNonce", "nonceHash", id("expired-nonce"))).toBe(false);
    expect(await exists("GoogleSignInNonce", "nonceHash", id("live-nonce"))).toBe(true);
    expect(result.mcpRefreshTokens).toBeGreaterThanOrEqual(1);
    expect(await exists("McpRefreshToken", "id", id("expired-refresh-token"))).toBe(false);
    expect(await exists("McpRefreshToken", "id", id("live-refresh-token"))).toBe(true);
    expect(result.phones).toBeGreaterThanOrEqual(1);
    expect(await exists("Device", "id", id("run-out-phone"))).toBe(false);
    expect(await exists("Device", "id", id("live-phone"))).toBe(true);
    expect(result.mcpGrants).toBeGreaterThanOrEqual(1);
    expect(await exists("McpGrant", "id", id("long-disconnected-grant"))).toBe(false);
    expect(await exists("McpGrant", "id", id("recently-disconnected-grant"))).toBe(true);
    expect(await exists("McpGrant", "id", id("live-grant"))).toBe(true);
    expect(result.mcpClients).toBeGreaterThanOrEqual(1);
    expect(await exists("McpClient", "id", `aim_ci_${id("old-unused-client")}`)).toBe(false);
    for (const name of ["old-used-client", "old-disconnected-client", "new-client"]) {
      expect(await exists("McpClient", "id", `aim_ci_${id(name)}`), name).toBe(true);
    }

    expect(result.waitingFiles).toBeGreaterThanOrEqual(3);
    for (const [name, onDisk, stays] of [
      ["waited-long", waitingFiles.old, false],
      ["waiting-orphan", waitingFiles.orphan, false],
      ["never-sent", waitingFiles.unfinished, false],
      ["being-sent", waitingFiles.sending, true],
      ["still-needed", waitingFiles.needed, true],
    ] as const) {
      expect(await exists("WaitingFile", "key", `waiting-files/${id(name)}`), name).toBe(stays);
      expect(existsSync(onDisk), `${name} in storage`).toBe(stays);
    }
    expect(await exists("Attachment", "id", id("waited-long")), "the attachment itself stays, for a device that has the file").toBe(true);

    expect(result.chatChanges).toBeGreaterThanOrEqual(1);
    expect(await exists("ProjectChatChange", "messageId", id("old-chat-change"))).toBe(false);
    expect(await exists("ProjectChatChange", "messageId", id("recent-chat-change"))).toBe(true);

    expect(result.githubRepositoryLists).toBeGreaterThanOrEqual(1);
    expect(await exists("GithubRepositoryList", "userId", id("member"))).toBe(false);
    expect(await exists("GithubRepositoryList", "userId", id("picking-member"))).toBe(true);

    // Deleted, with what cascades from them.
    expect(await exists("User", "id", id("old-guest"))).toBe(false);
    expect(await exists("Project", "id", id("old-guest-project"))).toBe(false);
    expect(await exists("Task", "id", id("old-guest-task"))).toBe(false);
    expect(await exists("ProjectChatAttachmentUpload", "id", id("guest-upload"))).toBe(false);
    expect(existsSync(guestFile)).toBe(false);
    expect(await exists("ProjectChatAttachmentUpload", "id", id("expired-upload"))).toBe(false);
    expect(existsSync(expiredFile)).toBe(false);
    for (const name of ["member-expired-session", "old-guest-session", "shared-guest-session"]) {
      expect(await exists("Session", "id", id(name)), name).toBe(false);
    }
    expect(await exists("PasswordResetToken", "id", id("used-token"))).toBe(false);
    expect(await exists("PasswordResetToken", "id", id("expired-token"))).toBe(false);
    expect(await exists("EmailVerificationToken", "id", id("expired-confirmation"))).toBe(false);
    expect(await exists("Notification", "id", id("old-notification"))).toBe(false);
    expect(await exists("RateLimit", "key", id("rate-expired"))).toBe(false);

    // Kept.
    for (const name of ["new-guest", "signed-in-guest", "shared-guest", "member"]) {
      expect(await exists("User", "id", id(name)), name).toBe(true);
    }
    expect(await exists("ProjectMember", "id", id("shared-membership"))).toBe(true);
    expect(await exists("Session", "id", id("member-session"))).toBe(true);
    expect(await exists("PasswordResetToken", "id", id("live-token"))).toBe(true);
    expect(await exists("EmailVerificationToken", "id", id("live-confirmation"))).toBe(true);
    expect(await exists("Notification", "id", id("recent-notification"))).toBe(true);
    expect(await exists("RateLimit", "key", id("rate-live"))).toBe(true);
    expect(await exists("ProjectChatAttachmentUpload", "id", id("pending-upload"))).toBe(true);
    expect(existsSync(pendingFile)).toBe(true);

    // Running it again changes nothing that is still in use.
    expect((await request.get("/api/cron/cleanup")).ok()).toBe(true);
    expect(await exists("User", "id", id("shared-guest"))).toBe(true);
    expect(await exists("Session", "id", id("member-session"))).toBe(true);
  } finally {
    for (const file of files) rmSync(file, { force: true });
    await sql(`DELETE FROM "EmailHourlyCount" WHERE hour = ANY($1::timestamp[])`, [emailHours]);
    await sql(`DELETE FROM "RateLimit" WHERE key LIKE $1`, [`e2e-cleanup-${run}-%`]);
    // Registrations and chat changes belong to no account, so they don't go with the users below.
    await sql(`DELETE FROM "McpClient" WHERE id LIKE $1`, [`aim_ci_e2e-cleanup-${run}-%`]);
    await sql(`DELETE FROM "ProjectChatChange" WHERE "messageId" LIKE $1`, [`e2e-cleanup-${run}-%`]);
    await sql(`DELETE FROM "User" WHERE id LIKE $1`, [`e2e-cleanup-${run}-%`]);
    await sql(`DELETE FROM "WaitingFile" WHERE key LIKE $1`, [`waiting-files/e2e-cleanup-${run}-%`]);
    await pool.end();
  }
});
