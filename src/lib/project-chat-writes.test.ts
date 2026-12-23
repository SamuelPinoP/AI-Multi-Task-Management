import assert from "node:assert/strict";
import test from "node:test";
import { projectChatQuotaConfig } from "./project-chat-quota";
import type { ProjectChatStoredAttachment } from "./project-chat-storage";

const NOW = Date.parse("2026-12-23T12:00:00Z");

/** The rows that `reserveChatUploads` adds, with a stand-in for the database: prisma.ts takes the client that's already there. */
async function reservedUploads(files: ProjectChatStoredAttachment[]) {
  const rows: (ProjectChatStoredAttachment & { expiresAt: Date })[] = [];
  const noBytes = { aggregate: async () => ({ _sum: { fileSize: null, size: null } }) };
  const client = {
    $executeRaw: async () => 1,
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(client),
    projectCommentAttachment: noBytes,
    waitingFile: noBytes,
    projectChatAttachmentUpload: {
      ...noBytes,
      findMany: async () => [],
      create: async ({ data }: { data: (typeof rows)[number] }) => ({ id: `upload-${rows.push(data)}` }),
    },
  };
  Object.assign(globalThis, { prisma: client, prismaPool: {} });
  const { reserveChatUploads } = await import("./project-chat-writes");
  const ids = await reserveChatUploads({ projectId: "project-1", userId: "user-1" }, files, projectChatQuotaConfig({}));
  return { ids, rows };
}

const video = (name: string): ProjectChatStoredAttachment => ({
  fileName: `project-chat/${name}`,
  originalName: name,
  fileType: "video/mp4",
  fileSize: 100 * 1024 ** 2,
  url: `s3://project-chat/${name}`,
  storageProvider: "AWS_S3",
  storageKey: `project-chat/${name}`,
});

test("a message can bring its uploads along for an hour, though their links stop working after 10 minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { ids, rows } = await reservedUploads([video("one.mp4"), video("two.mp4")]);
  assert.deepEqual(ids, ["upload-1", "upload-2"]);
  assert.deepEqual(
    rows.map(({ storageKey, expiresAt }) => [storageKey, expiresAt.toISOString()]),
    [
      ["project-chat/one.mp4", "2026-12-23T13:00:00.000Z"],
      ["project-chat/two.mp4", "2026-12-23T13:00:00.000Z"],
    ],
  );
});

test("a message can't bring along an upload that another message has just taken", async () => {
  // Only the message's transaction counts here, but prisma.ts wants a client when it loads.
  Object.assign(globalThis, { prisma: {}, prismaPool: {} });
  const { takeChatUploads, UnusableUploadsError } = await import("./project-chat-writes");
  const left = new Set(["upload-1", "upload-2", "upload-3"]);
  const deleteMany = async ({ where }: { where: { id: string } }) => ({ count: left.delete(where.id) ? 1 : 0 });
  const take = (...ids: string[]) => takeChatUploads({ projectChatAttachmentUpload: { deleteMany } } as never, { projectId: "project-1", userId: "user-1" }, ids);
  await take();
  await take("upload-1", "upload-2");
  await assert.rejects(take("upload-2", "upload-3"), (error) => {
    assert.ok(error instanceof UnusableUploadsError);
    assert.deepEqual(error.uploadIds, ["upload-2"]);
    return true;
  });
});
