import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { projectChatStorageTestHooks, type ProjectChatStoredAttachment } from "../project-chat-storage";
import { readFileTicket } from "./chat-core";
import { downloadLink, haveArrived, planUploads, standInSecret } from "./chat-files";

const SECRET = "a test secret of at least thirty-two characters";
const originalEnv = { ...process.env };
const originalHooks = { ...projectChatStorageTestHooks };
const request = new Request("http://10.0.2.2:3000/api/mobile/chats/p1/uploads", { headers: { host: "10.0.2.2:3000", authorization: "Bearer the-app's-token" } });

beforeEach(() => {
  for (const name of ["VERCEL", "VERCEL_ENV", "PREVIEW_DATABASE_URL", "APP_BASE_URL", "NEXT_PUBLIC_APP_URL", "AWS_REGION", "AWS_S3_BUCKET_NAME", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "PROJECT_CHAT_S3_PREFIX"]) {
    delete process.env[name];
  }
  process.env.MCP_TOKEN_SECRET = SECRET;
});

afterEach(() => {
  process.env = { ...originalEnv };
  Object.assign(projectChatStorageTestHooks, originalHooks);
});

/** Production's settings: the bucket, though the website keeps ordinary files in Vercel Blob. */
function withBucket(send: (command: unknown) => Promise<unknown> = async () => assert.fail("nothing to ask the bucket")) {
  Object.assign(process.env, {
    AWS_REGION: "auto",
    AWS_S3_BUCKET_NAME: "private-test-bucket",
    AWS_S3_PRESIGNED_URL_EXPIRATION_SECONDS: "600",
    PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER: "vercel-blob",
    PROJECT_CHAT_VIDEO_STORAGE_PROVIDER: "aws-s3",
  });
  projectChatStorageTestHooks.createS3Client = () => ({ send }) as unknown as S3Client;
}

const stored = (fields: Partial<ProjectChatStoredAttachment> = {}): ProjectChatStoredAttachment => ({
  fileName: "project-chat/9b-plan.pdf",
  originalName: "plan.pdf",
  fileType: "application/pdf",
  fileSize: 48_213,
  url: "s3://project-chat/9b-plan.pdf",
  storageProvider: "AWS_S3",
  storageKey: "project-chat/9b-plan.pdf",
  ...fields,
});

test("the phone sends every kind of file straight to the bucket, wherever the website keeps them", async () => {
  withBucket();
  const signed: PutObjectCommand[] = [];
  projectChatStorageTestHooks.presign = async (_client, command) => {
    assert.ok(command instanceof PutObjectCommand);
    signed.push(command);
    return `https://bucket.example/${signed.length}`;
  };
  const plans = (await planUploads(request, [{ name: "plan.pdf", size: 48_213 }, { name: "clip.mp4", size: 5 }]))!;
  assert.deepEqual(
    plans.map(({ url, seconds, headers, stored: { storageProvider, originalName, fileType, fileSize } }) => ({ url, seconds, headers, storageProvider, originalName, fileType, fileSize })),
    [
      { url: "https://bucket.example/1", seconds: 600, headers: { "Content-Type": "application/pdf" }, storageProvider: "AWS_S3", originalName: "plan.pdf", fileType: "application/pdf", fileSize: 48_213 },
      { url: "https://bucket.example/2", seconds: 600, headers: { "Content-Type": "video/mp4" }, storageProvider: "AWS_S3", originalName: "clip.mp4", fileType: "video/mp4", fileSize: 5 },
    ],
  );
  // The type and the number of bytes are signed, so nothing else fits the link.
  assert.deepEqual(signed.map(({ input }) => [input.Key, input.ContentType, input.ContentLength]), plans.map((plan) => [plan.stored.storageKey, plan.stored.fileType, plan.stored.fileSize]));
});

test("a file has arrived when all of it is in the bucket; one that hasn't stays there", async () => {
  let answer: () => unknown = () => ({ ContentLength: 48_213, ContentType: "application/pdf" });
  withBucket(async (command) => {
    assert.ok(command instanceof HeadObjectCommand, "it only looks");
    return answer();
  });
  assert.equal(await haveArrived([]), true);
  assert.equal(await haveArrived([stored(), stored()]), true);
  answer = () => ({ ContentLength: 48_000, ContentType: "application/pdf" });
  assert.equal(await haveArrived([stored()]), false, "cut short");
  answer = () => {
    throw Object.assign(new Error("Not there"), { name: "NotFound" });
  };
  assert.equal(await haveArrived([stored()]), false, "never sent");
  // An outage says nothing about the file, so the phone tries again with the same one.
  answer = () => {
    throw Object.assign(new Error("Slow down"), { name: "SlowDown" });
  };
  await assert.rejects(haveArrived([stored()]), /Slow down/);
});

test("a link to open a file is for that file alone, with its name and type", async () => {
  withBucket();
  let signed: unknown;
  projectChatStorageTestHooks.presign = async (_client, command) => {
    signed = command;
    return "https://bucket.example/signed";
  };
  assert.deepEqual(await downloadLink(request, stored()), { url: "https://bucket.example/signed", seconds: 600 });
  assert.ok(signed instanceof GetObjectCommand);
  assert.equal(signed.input.Key, "project-chat/9b-plan.pdf");
  assert.equal(signed.input.ResponseContentType, "application/pdf");
  assert.match(signed.input.ResponseContentDisposition ?? "", /^inline; filename="plan\.pdf"/);

  const blob = stored({ storageProvider: "VERCEL_BLOB", url: "https://blob.example/project-chat/9b.pdf" });
  assert.equal((await downloadLink(request, blob))?.url, "https://blob.example/project-chat/9b.pdf");
});

test("without a bucket, AI Multi stands in for it at the address the phone knows, signed for one file", async () => {
  const [plan] = (await planUploads(request, [{ name: "plan.pdf", size: 48_213 }]))!;
  assert.deepEqual(plan.headers, { "Content-Type": "application/pdf" });
  assert.equal(plan.stored.storageProvider, "LOCAL");
  assert.equal(plan.seconds, 600);
  const [, ticket] = /^http:\/\/10\.0\.2\.2:3000\/api\/mobile\/chat-files\/([\w.-]+)$/.exec(plan.url) ?? [];
  const { until, ...allowed } = readFileTicket(SECRET, ticket ?? "", "send", Date.now())!;
  assert.deepEqual(allowed, { use: "send", key: plan.stored.storageKey, type: "application/pdf", size: 48_213 });
  assert.ok(until > Date.now() + 590_000 && until <= Date.now() + 600_000);
  assert.equal(await haveArrived([plan.stored]), false, "not sent yet");

  const link = (await downloadLink(request, plan.stored))!;
  assert.equal(readFileTicket(SECRET, link.url.split("/").pop()!, "get", Date.now())?.key, plan.stored.storageKey);
});

test("AI Multi never stands in on Vercel, nor beside a bucket, and a preview with its own database leaves production's alone", async () => {
  assert.equal(standInSecret(), SECRET);
  withBucket();
  assert.equal(standInSecret(), null);

  Object.assign(process.env, { VERCEL: "1", VERCEL_ENV: "preview", PREVIEW_DATABASE_URL: "postgresql://preview.example/db" });
  assert.equal(standInSecret(), null);
  assert.equal(await planUploads(request, [{ name: "plan.pdf", size: 1 }]), null);
  assert.equal(await downloadLink(request, stored({ storageProvider: "LOCAL", storageKey: "9b.pdf" })), null);
});
