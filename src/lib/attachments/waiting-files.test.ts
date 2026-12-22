import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { projectChatStorageTestHooks } from "../project-chat-storage";
import { findWaitingFileStore, readLocalLink, waitingFileKey } from "./waiting-files";

const ID = "3f2b8c1e-0d4a-4b6f-9a57-6f0c1d2e3a4b";
const FILE = { key: waitingFileKey(ID), attachmentId: ID, size: 2_048 };

const originalEnv = { ...process.env };
const originalHooks = { ...projectChatStorageTestHooks };

afterEach(() => {
  process.env = { ...originalEnv };
  Object.assign(projectChatStorageTestHooks, originalHooks);
});

function withBucket(send: (command: unknown) => Promise<unknown> = async () => ({})) {
  Object.assign(process.env, { AWS_REGION: "auto", AWS_S3_BUCKET_NAME: "private-test-bucket", AWS_S3_PRESIGNED_URL_EXPIRATION_SECONDS: "300" });
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
  projectChatStorageTestHooks.createS3Client = () => ({ send }) as unknown as S3Client;
}

function withoutBucket() {
  delete process.env.AWS_REGION;
  delete process.env.AWS_S3_BUCKET_NAME;
}

test("a link to send a file takes exactly its bytes, as plain bytes, at its own address, for a few minutes", async () => {
  withBucket();
  let signed: unknown;
  let seconds: number | undefined;
  projectChatStorageTestHooks.presign = async (_client, command, options) => {
    signed = command;
    seconds = options?.expiresIn;
    return "https://bucket.example/signed";
  };
  const store = findWaitingFileStore()!;
  assert.deepEqual(await store.uploadLink(FILE), { url: "https://bucket.example/signed", headers: { "Content-Type": "application/octet-stream" } });
  assert.ok(signed instanceof PutObjectCommand);
  assert.deepEqual(signed.input, { Bucket: "private-test-bucket", Key: `waiting-files/${ID}`, ContentType: "application/octet-stream", ContentLength: 2_048 });
  assert.equal(seconds, 300);
  assert.equal(store.linkSeconds, 300);
});

test("a link to get a file is for that file alone", async () => {
  withBucket();
  let signed: unknown;
  projectChatStorageTestHooks.presign = async (_client, command) => {
    signed = command;
    return "https://bucket.example/signed";
  };
  assert.equal(await findWaitingFileStore()!.downloadLink(FILE), "https://bucket.example/signed");
  assert.ok(signed instanceof GetObjectCommand);
  assert.equal(signed.input.Key, `waiting-files/${ID}`);
});

test("a file has arrived only once all of it is in the bucket", async () => {
  let stored: { ContentLength: number; ContentType: string } | null = { ContentLength: 2_048, ContentType: "application/octet-stream" };
  withBucket(async (command) => {
    assert.ok(command instanceof HeadObjectCommand);
    if (!stored) throw Object.assign(new Error("Not there"), { name: "NotFound" });
    return stored;
  });
  const store = findWaitingFileStore()!;
  assert.equal(await store.hasArrived(FILE), true);
  stored = { ContentLength: 1_024, ContentType: "application/octet-stream" };
  assert.equal(await store.hasArrived(FILE), false);
  stored = null;
  assert.equal(await store.hasArrived(FILE), false);
});

test("a delivered file is deleted from the bucket", async () => {
  const deleted: unknown[] = [];
  withBucket(async (command) => {
    assert.ok(command instanceof DeleteObjectCommand);
    deleted.push(command.input.Key);
    return {};
  });
  await findWaitingFileStore()!.remove(FILE.key);
  assert.deepEqual(deleted, [`waiting-files/${ID}`]);
});

test("previews with a database of their own never reach production's bucket, and development needs none", async () => {
  const link = async () => findWaitingFileStore()?.downloadLink(FILE);
  withBucket();
  projectChatStorageTestHooks.presign = async () => "https://bucket.example/signed";
  assert.equal(await link(), "https://bucket.example/signed");
  Object.assign(process.env, { VERCEL: "1", VERCEL_ENV: "preview", PREVIEW_DATABASE_URL: "postgresql://preview.example/db" });
  assert.equal(await link(), undefined);

  withoutBucket();
  Object.assign(process.env, { VERCEL: "1", VERCEL_ENV: "production" });
  delete process.env.PREVIEW_DATABASE_URL;
  assert.equal(await link(), undefined, "nowhere on Vercel without a bucket");

  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  assert.match((await link())!, new RegExp(`^/api/attachments/${ID}/file\\?`));
});

test("in development a link is signed like the bucket's: for one file, one way, all of its bytes and ten minutes", async ({ mock }) => {
  withoutBucket();
  for (const name of ["VERCEL", "VERCEL_ENV", "PREVIEW_DATABASE_URL"]) delete process.env[name];
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
  const store = findWaitingFileStore()!;
  const { url, headers } = await store.uploadLink(FILE);
  assert.deepEqual(headers, { "Content-Type": "application/octet-stream" });
  const send = `http://localhost:3000${url}`;
  const get = `http://localhost:3000${await store.downloadLink(FILE)}`;
  assert.equal(readLocalLink("PUT", ID, send)?.size, 2_048);
  assert.ok(readLocalLink("GET", ID, get));

  const another = "9b2f8c1e-0d4a-4b6f-9a57-6f0c1d2e3a4b";
  assert.equal(readLocalLink("GET", ID, send), null, "a link to send a file doesn't get it");
  assert.equal(readLocalLink("PUT", ID, get), null, "nor the other way round");
  assert.equal(readLocalLink("GET", another, get), null, "another file");
  assert.equal(readLocalLink("PUT", ID, send.replace("size=2048", "size=4096")), null, "more bytes");
  assert.equal(readLocalLink("GET", ID, `http://localhost:3000/api/attachments/${ID}/file`), null, "no signature");
  mock.timers.tick(store.linkSeconds * 1000 - 1);
  assert.ok(readLocalLink("GET", ID, get));
  mock.timers.tick(1);
  assert.equal(readLocalLink("GET", ID, get), null, "too late");
});
