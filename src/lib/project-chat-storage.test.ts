import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import {
  checkS3Upload,
  confirmProjectChatDirectUploadedAttachment,
  configuredUploadProviders,
  createProjectChatAttachmentUploadPlan,
  deleteProjectChatAttachments,
  directUploadTarget,
  localChatFiles,
  projectChatS3UploadBytes,
  projectChatStorageTestHooks,
  ProjectChatUploadMissingError,
  readProjectChatAttachment,
  saveProjectChatAttachments,
  saysUploadIsMissing,
  selectUploadProvider,
  uploadAndPersistProjectChatAttachments,
} from "./project-chat-storage";

const originalEnv = { ...process.env };
const originalHooks = { ...projectChatStorageTestHooks };
const originalFetch = globalThis.fetch;

afterEach(() => {
  process.env = { ...originalEnv };
  Object.assign(projectChatStorageTestHooks, originalHooks);
  globalThis.fetch = originalFetch;
});

function configureHybrid() {
  process.env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER = "vercel-blob";
  process.env.PROJECT_CHAT_VIDEO_STORAGE_PROVIDER = "aws-s3";
  process.env.BLOB_READ_WRITE_TOKEN = "mock-token";
  process.env.AWS_REGION = "us-east-1";
  process.env.AWS_S3_BUCKET_NAME = "private-test-bucket";
  process.env.PROJECT_CHAT_BLOB_PREFIX = "project-chat";
  process.env.PROJECT_CHAT_S3_PREFIX = "project-chat";
  delete process.env.PROJECT_CHAT_STORAGE_PROVIDER;
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
}

function mockS3(send: (command: unknown) => Promise<unknown>) {
  projectChatStorageTestHooks.createS3Client = () => ({ send } as unknown as S3Client);
}

function mockBlob() {
  projectChatStorageTestHooks.blobPut = async (key) => ({ pathname: key, url: `https://blob.example/${key}`, downloadUrl: `https://blob.example/${key}?download=1`, contentType: "text/plain", contentDisposition: "inline", etag: "mock-etag" });
  projectChatStorageTestHooks.blobHead = async (key) => ({ pathname: key, url: `https://blob.example/${key}`, downloadUrl: `https://blob.example/${key}?download=1`, size: 1, uploadedAt: new Date(), contentType: "text/plain", contentDisposition: "inline", cacheControl: "public", etag: "mock-etag" });
  projectChatStorageTestHooks.blobDelete = async () => undefined;
}

test("configuration precedence supports hybrid, local, and legacy routing", () => {
  assert.deepEqual(configuredUploadProviders({ PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER: "vercel-blob", PROJECT_CHAT_VIDEO_STORAGE_PROVIDER: "aws-s3" }), { defaultProvider: "vercel-blob", videoProvider: "aws-s3" });
  assert.deepEqual(configuredUploadProviders({ PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER: "local", PROJECT_CHAT_VIDEO_STORAGE_PROVIDER: "local" }), { defaultProvider: "local", videoProvider: "local" });
  assert.deepEqual(configuredUploadProviders({ PROJECT_CHAT_STORAGE_PROVIDER: "vercel-blob" }), { defaultProvider: "vercel-blob", videoProvider: "vercel-blob" });
  assert.deepEqual(configuredUploadProviders({ PROJECT_CHAT_STORAGE_PROVIDER: "vercel-blob", PROJECT_CHAT_VIDEO_STORAGE_PROVIDER: "aws-s3" }), { defaultProvider: "vercel-blob", videoProvider: "aws-s3" });
});

test("selectUploadProvider routes validated video MIME to video storage", () => {
  assert.equal(selectUploadProvider({ mimeType: "video/mp4", defaultProvider: "vercel-blob", videoProvider: "aws-s3" }), "aws-s3");
  assert.equal(selectUploadProvider({ mimeType: "image/png", defaultProvider: "vercel-blob", videoProvider: "aws-s3" }), "vercel-blob");
});

test("hybrid upload stores AWS provider identity and command inputs for video", async () => {
  configureHybrid();
  let sent: unknown;
  mockS3(async (command) => { sent = command; return {}; });
  const [stored] = await saveProjectChatAttachments([new File(["video"], "clip.mp4", { type: "text/plain" })]);
  assert.ok(sent instanceof PutObjectCommand);
  const putCommand = sent as PutObjectCommand;
  assert.equal(putCommand.input.Bucket, "private-test-bucket");
  assert.match(String(putCommand.input.Key), /^project-chat\/[0-9a-f-]+-clip\.mp4$/);
  assert.equal(putCommand.input.ContentType, "video/mp4");
  assert.equal(Buffer.from(putCommand.input.Body as Uint8Array).toString(), "video");
  assert.equal("ACL" in putCommand.input, false);
  assert.equal(stored.storageProvider, "AWS_S3");
  assert.equal(stored.storageKey, putCommand.input.Key);
});

test("prepares browser-direct S3 upload plans for S3-routed videos", async () => {
  configureHybrid();
  let command: unknown;
  projectChatStorageTestHooks.presign = async (_client, value) => {
    command = value;
    return "https://signed.example/upload";
  };

  const plan = await createProjectChatAttachmentUploadPlan(new File(["video"], "clip.mp4", { type: "text/plain" }));
  assert.equal(plan.strategy, "direct-s3");
  if (plan.strategy !== "direct-s3") throw new Error("expected direct S3 plan");
  assert.ok(command instanceof PutObjectCommand);
  const putCommand = command as PutObjectCommand;
  assert.equal(putCommand.input.Bucket, "private-test-bucket");
  assert.match(String(putCommand.input.Key), /^project-chat\/[0-9a-f-]+-clip\.mp4$/);
  assert.equal(putCommand.input.ContentType, "video/mp4");
  assert.equal(putCommand.input.ContentLength, 5);
  assert.equal(plan.uploadUrl, "https://signed.example/upload");
  assert.deepEqual(plan.uploadHeaders, { "Content-Type": "video/mp4" });
  assert.equal(plan.storedAttachment.storageProvider, "AWS_S3");
});

test("presigned upload URLs only accept the declared number of bytes", async () => {
  configureHybrid();
  // Static fake credentials keep the real presigner offline.
  process.env.AWS_ACCESS_KEY_ID = "AKIAEXAMPLE";
  process.env.AWS_SECRET_ACCESS_KEY = "example-secret";
  process.env.AWS_S3_ENDPOINT = "https://account.r2.cloudflarestorage.com";

  const plan = await createProjectChatAttachmentUploadPlan({ name: "clip.mp4", type: "video/mp4", size: 1234 });
  if (plan.strategy !== "direct-s3") throw new Error("expected direct S3 plan");
  const signedHeaders = new URL(plan.uploadUrl).searchParams.get("X-Amz-SignedHeaders")?.split(";") ?? [];
  assert.ok(signedHeaders.includes("content-length"), `signed headers: ${signedHeaders.join(";")}`);
});

test("presigned URLs carry no SDK checksum of the empty request body", async () => {
  configureHybrid();
  // Static fake credentials keep the real presigner offline.
  process.env.AWS_ACCESS_KEY_ID = "AKIAEXAMPLE";
  process.env.AWS_SECRET_ACCESS_KEY = "example-secret";
  process.env.AWS_S3_ENDPOINT = "https://account.r2.cloudflarestorage.com";

  const plan = await createProjectChatAttachmentUploadPlan({ name: "clip.mp4", type: "video/mp4", size: 1234 });
  if (plan.strategy !== "direct-s3") throw new Error("expected direct S3 plan");
  const download = await readProjectChatAttachment(plan.storedAttachment);
  if (download.kind !== "redirect") throw new Error("expected presigned download redirect");

  for (const url of [plan.uploadUrl, download.url]) {
    const checksumParams = [...new URL(url).searchParams.keys()].filter((key) => key.toLowerCase().includes("checksum"));
    assert.deepEqual(checksumParams, [], url.split("?")[0]);
  }
});

test("projectChatS3UploadBytes counts only files routed to S3", () => {
  configureHybrid();
  const files = [
    { name: "clip.mp4", size: 300 },
    { name: "notes.pdf", size: 20 },
    { name: "intro.mov", size: 100 },
  ];
  assert.equal(projectChatS3UploadBytes(files), 400);

  process.env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER = "aws-s3";
  assert.equal(projectChatS3UploadBytes(files), 420);

  process.env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER = "local";
  process.env.PROJECT_CHAT_VIDEO_STORAGE_PROVIDER = "local";
  assert.equal(projectChatS3UploadBytes(files), 0);
});

test("hybrid upload stores Vercel provider identity for ordinary files", async () => {
  configureHybrid();
  mockBlob();
  const [stored] = await saveProjectChatAttachments([new File(["text"], "notes.txt", { type: "video/mp4" })]);
  assert.equal(stored.storageProvider, "VERCEL_BLOB");
  assert.match(stored.storageKey, /^project-chat\/[0-9a-f-]+\.txt$/);
  assert.equal(stored.fileType, "text/plain");
});

test("local/local stores all types locally and local/S3 routes only videos to S3", async () => {
  process.env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER = "local";
  process.env.PROJECT_CHAT_VIDEO_STORAGE_PROVIDER = "local";
  const stored = await saveProjectChatAttachments([new File(["x"], "note.txt"), new File(["v"], "clip.mp4")]);
  assert.deepEqual(stored.map((item) => item.storageProvider), ["LOCAL", "LOCAL"]);
  await deleteProjectChatAttachments(stored);

  configureHybrid();
  process.env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER = "local";
  let commands = 0;
  mockS3(async () => { commands += 1; return {}; });
  const mixed = await saveProjectChatAttachments([new File(["x"], "note.txt"), new File(["v"], "clip.mp4")]);
  assert.deepEqual(mixed.map((item) => item.storageProvider), ["LOCAL", "AWS_S3"]);
  assert.equal(commands, 1);
  await deleteProjectChatAttachments([mixed[0]]);
});

test("confirms direct S3 uploads before attachment metadata is persisted", async (t) => {
  configureHybrid();
  let command: unknown;
  mockS3(async (value) => {
    command = value;
    return { ContentLength: 5, ContentType: "video/mp4" };
  });

  const attachment = {
    fileName: "project-chat/video.mp4",
    originalName: "video.mp4",
    fileType: "video/mp4",
    fileSize: 5,
    url: "s3://project-chat/video.mp4",
    storageProvider: "AWS_S3" as const,
    storageKey: "project-chat/video.mp4",
  };
  await confirmProjectChatDirectUploadedAttachment(attachment);
  assert.ok(command instanceof HeadObjectCommand);

  t.mock.method(console, "error", () => undefined);
  mockS3(async () => ({ ContentLength: 4, ContentType: "video/mp4" }));
  await assert.rejects(() => confirmProjectChatDirectUploadedAttachment(attachment), /uploaded attachment could not be verified/i);
});

test("a file that isn't what was announced is deleted, and one the bucket couldn't be asked about is kept", async (t) => {
  configureHybrid();
  t.mock.method(console, "error", () => undefined);
  const attachment = { fileName: "project-chat/video.mp4", originalName: "video.mp4", fileType: "video/mp4", fileSize: 5, url: "s3://project-chat/video.mp4", storageProvider: "AWS_S3" as const, storageKey: "project-chat/video.mp4" };
  const deletedAfter = async (answer: () => unknown) => {
    const deleted: unknown[] = [];
    mockS3(async (command) => {
      if (command instanceof DeleteObjectCommand) return deleted.push(command.input.Key);
      return answer();
    });
    await assert.rejects(confirmProjectChatDirectUploadedAttachment(attachment), /uploaded attachment could not be verified/i);
    return deleted;
  };
  assert.deepEqual(await deletedAfter(() => ({ ContentLength: 4, ContentType: "video/mp4" })), ["project-chat/video.mp4"], "not all of it");
  assert.deepEqual(await deletedAfter(() => ({ ContentLength: 5, ContentType: "text/html" })), ["project-chat/video.mp4"], "another type");
  assert.deepEqual(await deletedAfter(() => { throw Object.assign(new Error("Outage"), { name: "ServiceUnavailable" }); }), [], "an outage");
  assert.deepEqual(await deletedAfter(() => { throw Object.assign(new Error("No answer"), { name: "TimeoutError" }); }), [], "no answer");
});

test("confirming an upload tells one that has to be sent again from one the bucket couldn't be asked about", async (t) => {
  configureHybrid();
  t.mock.method(console, "error", () => undefined);
  const video = { fileName: "project-chat/video.mp4", originalName: "video.mp4", fileType: "video/mp4", fileSize: 5, url: "s3://project-chat/video.mp4", storageProvider: "AWS_S3" as const, storageKey: "project-chat/video.mp4" };
  const sendAgain = (file: Parameters<typeof confirmProjectChatDirectUploadedAttachment>[0]) =>
    confirmProjectChatDirectUploadedAttachment(file).then(() => null, (error: unknown) => error instanceof ProjectChatUploadMissingError);
  const failWith = (name: string) => mockS3(async () => { throw Object.assign(new Error(name), { name }); });
  mockS3(async () => ({ ContentLength: 5, ContentType: "video/mp4" }));
  assert.equal(await sendAgain(video), null, "all of it is there");
  mockS3(async () => ({ ContentLength: 4, ContentType: "video/mp4" }));
  assert.equal(await sendAgain(video), true, "not all of it");
  failWith("NotFound");
  assert.equal(await sendAgain(video), true, "none of it");
  failWith("ServiceUnavailable");
  assert.equal(await sendAgain(video), false, "an outage");

  // The local folder, where there's no bucket.
  const note = localChatFiles.plan({ name: "note.txt", size: 5 });
  assert.equal(await sendAgain(note), true);
  try {
    await localChatFiles.write(note.storageKey, new TextEncoder().encode("hell"));
    assert.equal(await sendAgain(note), true);
    await localChatFiles.write(note.storageKey, new TextEncoder().encode("hello"));
    assert.equal(await sendAgain(note), null);
  } finally {
    await deleteProjectChatAttachments([note]);
  }
});

test("a check of an upload tells a file that isn't there from a bucket that couldn't say", async () => {
  configureHybrid();
  const saysMissing = async (send: () => Promise<unknown>) => {
    mockS3(send);
    const error = await checkS3Upload(directUploadTarget()!, { key: "project-chat/video.mp4", type: "video/mp4", size: 5 }).then(() => null, (reason: unknown) => reason);
    return error === null ? null : saysUploadIsMissing(error);
  };
  assert.equal(await saysMissing(async () => ({ ContentLength: 5, ContentType: "video/mp4" })), null, "there");
  assert.equal(await saysMissing(async () => ({ ContentLength: 4, ContentType: "video/mp4" })), true);
  assert.equal(await saysMissing(async () => ({ ContentLength: 5, ContentType: "text/html" })), true);
  assert.equal(await saysMissing(async () => { throw Object.assign(new Error("Not there"), { name: "NotFound" }); }), true);
  assert.equal(await saysMissing(async () => { throw Object.assign(new Error("Outage"), { name: "ServiceUnavailable" }); }), false);
});

test("a file can go straight to the bucket though the website keeps its kind elsewhere", async () => {
  configureHybrid();
  projectChatStorageTestHooks.presign = async () => "https://signed.example/upload";
  const file = { name: "note.txt", type: "", size: 5 };
  assert.deepEqual(await createProjectChatAttachmentUploadPlan(file), { strategy: "multipart", provider: "vercel-blob" });
  const plan = await createProjectChatAttachmentUploadPlan(file, "aws-s3");
  assert.equal(plan.strategy, "direct-s3");
  if (plan.strategy === "direct-s3") assert.equal(plan.storedAttachment.fileType, "text/plain");
});

test("a local file can be planned first and written later", async () => {
  const plan = localChatFiles.plan({ name: "Note one.txt", size: 5 });
  assert.match(plan.storageKey, /^[0-9a-f-]{36}\.txt$/);
  assert.deepEqual([plan.storageProvider, plan.originalName, plan.fileType, plan.fileSize], ["LOCAL", "Note one.txt", "text/plain", 5]);
  assert.equal(await localChatFiles.size(plan.storageKey), null);
  await localChatFiles.write(plan.storageKey, new TextEncoder().encode("hello"));
  try {
    assert.equal(await localChatFiles.size(plan.storageKey), 5);
    assert.equal((await localChatFiles.read(plan.storageKey)).toString(), "hello");
  } finally {
    await deleteProjectChatAttachments([plan]);
  }
  await assert.rejects(localChatFiles.write("../elsewhere.txt", new Uint8Array()), /Invalid local attachment key/);
});

test("downloads and deletes use each recorded provider, not upload defaults", async () => {
  configureHybrid();
  let command: unknown;
  mockS3(async (value) => { command = value; return {}; });
  projectChatStorageTestHooks.presign = async (_client: Parameters<typeof originalHooks.presign>[0], value: Parameters<typeof originalHooks.presign>[1]) => {
    command = value;
    return "https://signed.example/object";
  };
  const aws = { storageProvider: "AWS_S3" as const, storageKey: "project-chat/video.mp4", fileType: "video/mp4", url: "s3://project-chat/video.mp4" };
  assert.deepEqual(await readProjectChatAttachment(aws, { disposition: "attachment", fileName: "video.mp4" }), { kind: "redirect", url: "https://signed.example/object", expiresIn: 600 });
  assert.ok(command instanceof GetObjectCommand);
  const getCommand = command as GetObjectCommand;
  assert.equal(getCommand.input.ResponseContentDisposition, `attachment; filename="video.mp4"; filename*=UTF-8''video.mp4`);
  assert.equal(getCommand.input.ResponseContentType, "video/mp4");
  await deleteProjectChatAttachments([aws]);
  assert.ok(command instanceof DeleteObjectCommand);

  mockBlob();
  globalThis.fetch = async () => new Response("blob", { headers: { "content-type": "text/plain" } });
  const blob = { storageProvider: "VERCEL_BLOB" as const, storageKey: "project-chat/note.txt", fileType: "text/plain", url: "https://stale.example/ignored" };
  const result = await readProjectChatAttachment(blob);
  assert.equal(result.kind, "body");
  await deleteProjectChatAttachments([blob]);
});

test("rejects invalid stored providers and provider/key combinations", async () => {
  configureHybrid();
  await assert.rejects(() => readProjectChatAttachment({ storageProvider: "INVALID" as never, storageKey: "project-chat/a.txt", fileType: "text/plain", url: "" }), /Invalid stored attachment provider/);
  await assert.rejects(() => deleteProjectChatAttachments([{ storageProvider: "AWS_S3", storageKey: "other/a.txt", fileType: "text/plain", url: "" }]), /Invalid aws-s3 attachment key/);
  await assert.rejects(() => deleteProjectChatAttachments([{ storageProvider: "LOCAL", storageKey: "../a.txt", fileType: "text/plain", url: "" }]), /Invalid local attachment key/);
});

test("cloud configuration is required only for selected upload providers", async () => {
  process.env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER = "local";
  process.env.PROJECT_CHAT_VIDEO_STORAGE_PROVIDER = "local";
  delete process.env.AWS_REGION;
  delete process.env.AWS_S3_BUCKET_NAME;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  const [local] = await saveProjectChatAttachments([new File(["x"], "note.txt")]);
  await deleteProjectChatAttachments([local]);

  process.env.PROJECT_CHAT_VIDEO_STORAGE_PROVIDER = "aws-s3";
  await assert.rejects(() => saveProjectChatAttachments([new File(["v"], "clip.mp4")]), /AWS_REGION/);
  process.env.PROJECT_CHAT_VIDEO_STORAGE_PROVIDER = "local";
  process.env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER = "vercel-blob";
  await assert.rejects(() => saveProjectChatAttachments([new File(["x"], "note.txt")]), /BLOB_READ_WRITE_TOKEN/);
});

test("persistence failure triggers provider-aware compensating cleanup", async () => {
  configureHybrid();
  let deleted = false;
  mockBlob();
  projectChatStorageTestHooks.blobDelete = async () => { deleted = true; };
  const databaseError = new Error("database failed");
  await assert.rejects(() => uploadAndPersistProjectChatAttachments([new File(["x"], "note.txt")], async () => { throw databaseError; }), (error) => error === databaseError);
  assert.equal(deleted, true);
});

test("a message that can't be saved keeps the files sent ahead of it, and deletes those that came with it", async () => {
  configureHybrid();
  mockBlob();
  const deleted: unknown[] = [];
  projectChatStorageTestHooks.blobDelete = async (key) => { deleted.push(key); };
  mockS3(async (command) => { if (command instanceof DeleteObjectCommand) deleted.push(command.input.Key); return {}; });
  const video = { fileName: "project-chat/video.mp4", originalName: "video.mp4", fileType: "video/mp4", fileSize: 5, url: "s3://project-chat/video.mp4", storageProvider: "AWS_S3" as const, storageKey: "project-chat/video.mp4" };
  const databaseError = new Error("database failed");
  let ofMessage: string[] = [];
  const save = uploadAndPersistProjectChatAttachments([new File(["x"], "note.txt")], async (attachments) => {
    ofMessage = attachments.map((attachment) => attachment.storageKey);
    throw databaseError;
  }, [video]);
  await assert.rejects(save, (error) => error === databaseError);
  assert.equal(ofMessage.length, 2);
  assert.equal(ofMessage[0], video.storageKey);
  assert.deepEqual(deleted, [ofMessage[1]]);
});

test("cleanup failure is safely logged without hiding persistence failure", async (t) => {
  configureHybrid();
  mockBlob();
  projectChatStorageTestHooks.blobDelete = async () => { throw new Error("private cloud detail"); };
  const databaseError = new Error("database failed");
  const logged: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  await assert.rejects(() => uploadAndPersistProjectChatAttachments([new File(["x"], "note.txt")], async () => { throw databaseError; }), (error) => error === databaseError);
  const compensationLog = logged.find((entry) => entry[0] === "project_chat_storage_compensating_delete_failed");
  assert.ok(compensationLog);
  assert.deepEqual(compensationLog[1], { operation: "uploadRollback", errorName: "Error" });
});
