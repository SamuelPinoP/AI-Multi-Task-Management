import "server-only";

import { randomUUID } from "crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { del, head, put } from "@vercel/blob";
import { mkdir, readFile, stat, unlink, writeFile } from "fs/promises";
import path from "path";
import {
  attachmentContentType,
  sanitizeAttachmentName,
  validateProjectChatAttachment,
} from "@/lib/project-chat-attachment-validation";

const DEFAULT_PUBLIC_UPLOAD_PATH = "/uploads/project-chat";
const DEFAULT_STORAGE_PREFIX = "project-chat";
const DEFAULT_PRESIGNED_EXPIRATION_SECONDS = 600;
const LOCAL_UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "project-chat");

export type StorageProvider = "local" | "vercel-blob" | "aws-s3";
export type DatabaseStorageProvider = "LOCAL" | "VERCEL_BLOB" | "AWS_S3";

export type ProjectChatStoredAttachment = {
  fileName: string;
  originalName: string;
  fileType: string;
  fileSize: number;
  url: string;
  storageProvider: DatabaseStorageProvider;
  storageKey: string;
};

export type ProjectChatStoredAttachmentReference = Pick<
  ProjectChatStoredAttachment,
  "storageProvider" | "storageKey" | "fileType" | "url"
>;

export type ProjectChatAttachmentUploadPlan =
  | { strategy: "multipart"; provider: StorageProvider }
  | {
      strategy: "direct-s3";
      storedAttachment: ProjectChatStoredAttachment;
      uploadUrl: string;
      uploadMethod: "PUT";
      uploadHeaders: Record<string, string>;
      expiresIn: number;
    };

export type ProjectChatAttachmentReadResult =
  | { kind: "body"; body: BodyInit; contentType: string }
  | { kind: "redirect"; url: string; expiresIn: number };

export type ProjectChatAttachmentDisposition = "inline" | "attachment";

export type ProjectChatAttachmentReadOptions = {
  disposition?: ProjectChatAttachmentDisposition;
  fileName?: string;
};

export class ProjectChatStorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectChatStorageConfigError";
  }
}

export function isProjectChatStorageConfigError(error: unknown): error is ProjectChatStorageConfigError {
  return error instanceof ProjectChatStorageConfigError;
}

type ProjectChatS3PresignCommand = GetObjectCommand | PutObjectCommand;
type ProjectChatS3Presign = (
  client: S3Client,
  command: ProjectChatS3PresignCommand,
  options: { expiresIn: number },
) => Promise<string>;

const presignProjectChatS3Url: ProjectChatS3Presign = (client, command, options) =>
  getSignedUrl(client, command, options);

export const projectChatStorageTestHooks = {
  createS3Client: (options: S3ClientConfig) => new S3Client(options),
  presign: presignProjectChatS3Url,
  blobPut: put,
  blobHead: head,
  blobDelete: del,
};

const APPLICATION_PROVIDER: Record<DatabaseStorageProvider, StorageProvider> = {
  LOCAL: "local",
  VERCEL_BLOB: "vercel-blob",
  AWS_S3: "aws-s3",
};

let legacyWarningPrinted = false;

function parseProvider(value: string | undefined, variable: string): StorageProvider | undefined {
  const cleaned = value?.trim();
  if (!cleaned) return undefined;
  if (cleaned === "local" || cleaned === "vercel-blob" || cleaned === "aws-s3") return cleaned;
  throw new ProjectChatStorageConfigError(`Invalid ${variable}. Use "local", "vercel-blob", or "aws-s3".`);
}

/** The S3-compatible bucket, and how many seconds the links it signs work for. */
export type S3Target = { bucket: string; client: S3Client; expiresIn: number };

/**
 * The S3-compatible bucket (Cloudflare R2 in production), or null where it
 * isn't configured (local development and previews). Database backups use it,
 * and so do attached files on their way to other devices (#743).
 */
export function projectChatS3Target(): S3Target | null {
  if (!process.env.AWS_S3_BUCKET_NAME?.trim() || !process.env.AWS_REGION?.trim()) return null;
  const { bucket, client, expiresIn } = s3Config();
  return { bucket, client, expiresIn };
}

/**
 * The bucket for files that browsers and phones send it themselves (#743, #746), or null without one, or on a preview with
 * a database of its own, which must not write to production's bucket.
 */
export function directUploadTarget(): S3Target | null {
  const previewDatabase = process.env.VERCEL_ENV === "preview" && Boolean(process.env.PREVIEW_DATABASE_URL?.trim());
  return previewDatabase ? null : projectChatS3Target();
}

type S3File = { key: string; type: string; size: number };

class UploadMismatchError extends Error {}

/**
 * A link a browser can PUT exactly this file to. Its type and its number of bytes are signed into the link, so
 * nothing bigger than what the storage quota made room for can be sent.
 */
export function signS3Upload({ bucket, client, expiresIn }: S3Target, file: S3File) {
  const command = new PutObjectCommand({ Bucket: bucket, Key: file.key, ContentType: file.type, ContentLength: file.size });
  return projectChatStorageTestHooks.presign(client, command, { expiresIn });
}

/** A link to a stored file; `response` says how the browser should take it. */
export function signS3Download({ bucket, client, expiresIn }: S3Target, key: string, response: { disposition?: string; type?: string } = {}) {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentDisposition: response.disposition, ResponseContentType: response.type });
  return projectChatStorageTestHooks.presign(client, command, { expiresIn });
}

/** Throws unless all of a file sent with `signS3Upload` arrived, as the type it was signed for. */
export async function checkS3Upload({ bucket, client }: S3Target, file: S3File) {
  const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: file.key }));
  if (result.ContentLength !== file.size) throw new UploadMismatchError("Uploaded attachment size did not match.");
  const storedContentType = result.ContentType?.split(";")[0]?.trim().toLowerCase();
  if (storedContentType && storedContentType !== file.type.toLowerCase()) {
    throw new UploadMismatchError("Uploaded attachment content type did not match.");
  }
}

/** Whether an error of `checkS3Upload` says that the file isn't there, or not all of it, rather than that the bucket couldn't say. */
export function saysUploadIsMissing(error: unknown) {
  return error instanceof UploadMismatchError || (error instanceof Error && error.name === "NotFound");
}

/** Deletes a stored file. One that's gone already is no error. */
export async function deleteS3File({ bucket, client }: S3Target, key: string) {
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export function configuredUploadProviders(env: Record<string, string | undefined> = process.env) {
  const legacy = parseProvider(env.PROJECT_CHAT_STORAGE_PROVIDER, "PROJECT_CHAT_STORAGE_PROVIDER");
  const configuredDefault = parseProvider(env.PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER, "PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER");
  const configuredVideo = parseProvider(env.PROJECT_CHAT_VIDEO_STORAGE_PROVIDER, "PROJECT_CHAT_VIDEO_STORAGE_PROVIDER");
  if (legacy && !legacyWarningPrinted) {
    console.warn("project_chat_storage_deprecated_config", {
      variable: "PROJECT_CHAT_STORAGE_PROVIDER",
      replacement: ["PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER", "PROJECT_CHAT_VIDEO_STORAGE_PROVIDER"],
    });
    legacyWarningPrinted = true;
  }
  const defaultProvider = configuredDefault || legacy || "local";
  const videoProvider = configuredVideo || legacy || defaultProvider;
  return { defaultProvider, videoProvider };
}

export function selectUploadProvider({
  mimeType,
  defaultProvider,
  videoProvider,
}: {
  mimeType: string;
  defaultProvider: StorageProvider;
  videoProvider: StorageProvider;
}) {
  return mimeType.startsWith("video/") ? videoProvider : defaultProvider;
}

function storagePrefix(value: string | undefined, variable: string) {
  const prefix = (value?.trim() || DEFAULT_STORAGE_PREFIX).replace(/^\/+|\/+$/g, "");
  if (!prefix || prefix.split("/").some((part) => part === "." || part === "..")) {
    throw new ProjectChatStorageConfigError(`${variable} is invalid.`);
  }
  return prefix;
}

function requireBlobToken() {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new ProjectChatStorageConfigError("Vercel Blob storage is selected, but BLOB_READ_WRITE_TOKEN is missing.");
  return token;
}

function s3Config() {
  const region = process.env.AWS_REGION?.trim();
  const bucket = process.env.AWS_S3_BUCKET_NAME?.trim();
  if (!region || !bucket) {
    console.error("project_chat_storage_config_error", {
      provider: "aws-s3",
      missing: [!region && "AWS_REGION", !bucket && "AWS_S3_BUCKET_NAME"].filter(Boolean),
    });
    throw new ProjectChatStorageConfigError("AWS S3 storage requires AWS_REGION and AWS_S3_BUCKET_NAME.");
  }
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
  if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
    throw new ProjectChatStorageConfigError("Set both AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or omit both to use the AWS default credential provider chain.");
  }
  const rawExpiration = process.env.AWS_S3_PRESIGNED_URL_EXPIRATION_SECONDS?.trim();
  const expiresIn = rawExpiration ? Number(rawExpiration) : DEFAULT_PRESIGNED_EXPIRATION_SECONDS;
  if (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 3600) {
    throw new ProjectChatStorageConfigError("AWS_S3_PRESIGNED_URL_EXPIRATION_SECONDS must be an integer from 60 through 3600.");
  }
  const forcePathStyle = process.env.AWS_S3_FORCE_PATH_STYLE?.trim();
  if (forcePathStyle && forcePathStyle !== "true" && forcePathStyle !== "false") {
    throw new ProjectChatStorageConfigError('AWS_S3_FORCE_PATH_STYLE must be "true" or "false".');
  }
  return {
    bucket,
    prefix: storagePrefix(process.env.PROJECT_CHAT_S3_PREFIX, "PROJECT_CHAT_S3_PREFIX"),
    expiresIn,
    client: projectChatStorageTestHooks.createS3Client({
      region,
      ...(process.env.AWS_S3_ENDPOINT?.trim() ? { endpoint: process.env.AWS_S3_ENDPOINT.trim() } : {}),
      ...(forcePathStyle ? { forcePathStyle: forcePathStyle === "true" } : {}),
      ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
      // By default the SDK puts a CRC32 of the still-empty body into presigned
      // PUT URLs (x-amz-checksum-crc32=AAAAAA==), so storage can reject the real
      // file as a checksum mismatch. Only add checksums an operation requires.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  };
}

function assertLocalKey(key: string) {
  if (!key || key !== path.basename(key) || key.includes("..") || key.includes("\\")) throw new Error("Invalid local attachment key.");
}

function assertPrefixedKey(key: string, prefix: string, provider: StorageProvider) {
  if (!key.startsWith(`${prefix}/`) || key.includes("..") || key.includes("\\")) {
    throw new Error(`Invalid ${provider} attachment key.`);
  }
}

function resolveStoredProvider(value: unknown): StorageProvider {
  if (typeof value !== "string" || !(value in APPLICATION_PROVIDER)) throw new Error("Invalid stored attachment provider.");
  return APPLICATION_PROVIDER[value as DatabaseStorageProvider];
}

function s3StoredAttachment(file: Pick<File, "name" | "size">, prefix: string) {
  const originalName = sanitizeAttachmentName(file.name);
  const key = `${prefix}/${randomUUID()}-${originalName}`;
  const type = attachmentContentType(file);
  return {
    fileName: key,
    originalName,
    fileType: type,
    fileSize: file.size,
    url: `s3://${key}`,
    storageProvider: "AWS_S3" as const,
    storageKey: key,
  };
}

function sanitizeDownloadName(name: string) {
  return (
    name
      .replace(/[\\/]/g, "-")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 180) || "attachment"
  );
}

export function projectChatAttachmentContentDisposition(
  fileName: string,
  disposition: ProjectChatAttachmentDisposition = "attachment",
) {
  const safeName = sanitizeDownloadName(fileName);
  const fallbackName = safeName
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  return `${disposition}; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`;
}

type StorageAdapter = {
  upload(file: File): Promise<ProjectChatStoredAttachment>;
  read(attachment: ProjectChatStoredAttachmentReference, options?: ProjectChatAttachmentReadOptions): Promise<ProjectChatAttachmentReadResult>;
  delete(attachment: ProjectChatStoredAttachmentReference): Promise<void>;
};

/** The local folder, one step at a time: the Android app sends a file's bytes on their own where there's no bucket (src/lib/mobile/chat-files.ts). */
export const localChatFiles = {
  /** What a file will be stored as. */
  plan(file: Pick<File, "name" | "size">): ProjectChatStoredAttachment {
    const originalName = sanitizeAttachmentName(file.name);
    const key = `${randomUUID()}${path.extname(originalName).toLowerCase()}`;
    const publicPath = `/${(process.env.PROJECT_CHAT_PUBLIC_UPLOAD_PATH || DEFAULT_PUBLIC_UPLOAD_PATH).trim().replace(/^\/+|\/+$/g, "")}`;
    return { fileName: key, originalName, fileType: attachmentContentType(file), fileSize: file.size, url: `${publicPath}/${key}`, storageProvider: "LOCAL", storageKey: key };
  },
  async write(key: string, bytes: Uint8Array) {
    assertLocalKey(key);
    await mkdir(LOCAL_UPLOAD_DIR, { recursive: true });
    await writeFile(path.join(LOCAL_UPLOAD_DIR, key), bytes);
  },
  async read(key: string) {
    assertLocalKey(key);
    return readFile(path.join(LOCAL_UPLOAD_DIR, key));
  },
  /** How many bytes of a file are there, or null when it isn't. */
  async size(key: string) {
    assertLocalKey(key);
    return (await stat(path.join(LOCAL_UPLOAD_DIR, key)).catch(() => null))?.size ?? null;
  },
};

const localAdapter: StorageAdapter = {
  async upload(file) {
    const stored = localChatFiles.plan(file);
    await localChatFiles.write(stored.storageKey, new Uint8Array(await file.arrayBuffer()));
    return stored;
  },
  async read(attachment) {
    return { kind: "body", body: await localChatFiles.read(attachment.storageKey), contentType: attachment.fileType };
  },
  async delete(attachment) {
    assertLocalKey(attachment.storageKey);
    await unlink(path.join(LOCAL_UPLOAD_DIR, attachment.storageKey)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  },
};

const blobAdapter: StorageAdapter = {
  async upload(file) {
    const token = requireBlobToken();
    const prefix = storagePrefix(process.env.PROJECT_CHAT_BLOB_PREFIX, "PROJECT_CHAT_BLOB_PREFIX");
    const originalName = sanitizeAttachmentName(file.name);
    const key = `${prefix}/${randomUUID()}${path.extname(originalName).toLowerCase()}`;
    const type = attachmentContentType(file);
    try {
      const blob = await projectChatStorageTestHooks.blobPut(key, file, { access: "public", addRandomSuffix: false, contentType: type, token, multipart: file.size > 10 * 1024 * 1024 });
      return { fileName: key, originalName, fileType: type, fileSize: file.size, url: blob.url, storageProvider: "VERCEL_BLOB", storageKey: key };
    } catch (error) {
      console.error("project_chat_storage_upload_failed", { provider: "vercel-blob", operation: "put", errorName: error instanceof Error ? error.name : "UnknownError" });
      throw new Error("The attachment could not be stored.");
    }
  },
  async read(attachment) {
    const token = requireBlobToken();
    const prefix = storagePrefix(process.env.PROJECT_CHAT_BLOB_PREFIX, "PROJECT_CHAT_BLOB_PREFIX");
    assertPrefixedKey(attachment.storageKey, prefix, "vercel-blob");
    try {
      const blob = await projectChatStorageTestHooks.blobHead(attachment.storageKey, { token });
      const response = await fetch(blob.url);
      if (!response.ok || !response.body) throw new Error("BlobFetchError");
      return { kind: "body", body: response.body, contentType: response.headers.get("content-type") || attachment.fileType };
    } catch (error) {
      console.error("project_chat_storage_download_failed", { provider: "vercel-blob", operation: "head/fetch", errorName: error instanceof Error ? error.name : "UnknownError" });
      throw new Error("The stored attachment could not be loaded.");
    }
  },
  async delete(attachment) {
    const token = requireBlobToken();
    const prefix = storagePrefix(process.env.PROJECT_CHAT_BLOB_PREFIX, "PROJECT_CHAT_BLOB_PREFIX");
    assertPrefixedKey(attachment.storageKey, prefix, "vercel-blob");
    try {
      await projectChatStorageTestHooks.blobDelete(attachment.storageKey, { token });
    } catch (error) {
      console.error("project_chat_storage_delete_failed", { provider: "vercel-blob", operation: "del", errorName: error instanceof Error ? error.name : "UnknownError" });
      throw new Error("The stored attachment could not be deleted.");
    }
  },
};

const s3Adapter: StorageAdapter = {
  async upload(file) {
    const config = s3Config();
    const storedAttachment = s3StoredAttachment(file, config.prefix);
    try {
      await config.client.send(new PutObjectCommand({ Bucket: config.bucket, Key: storedAttachment.storageKey, Body: Buffer.from(await file.arrayBuffer()), ContentType: storedAttachment.fileType }));
      return storedAttachment;
    } catch (error) {
      console.error("project_chat_storage_upload_failed", { provider: "aws-s3", operation: "PutObject", errorName: error instanceof Error ? error.name : "UnknownError" });
      throw new Error("The attachment could not be stored.");
    }
  },
  async read(attachment, options) {
    const config = s3Config();
    assertPrefixedKey(attachment.storageKey, config.prefix, "aws-s3");
    try {
      const url = await signS3Download(config, attachment.storageKey, {
        disposition: projectChatAttachmentContentDisposition(options?.fileName || path.basename(attachment.storageKey), options?.disposition || "inline"),
        type: attachment.fileType,
      });
      return { kind: "redirect", url, expiresIn: config.expiresIn };
    } catch (error) {
      console.error("project_chat_storage_download_url_failed", { provider: "aws-s3", operation: "GetObjectPresign", errorName: error instanceof Error ? error.name : "UnknownError" });
      throw new Error("A secure attachment download could not be prepared.");
    }
  },
  async delete(attachment) {
    const config = s3Config();
    assertPrefixedKey(attachment.storageKey, config.prefix, "aws-s3");
    try {
      await deleteS3File(config, attachment.storageKey);
    } catch (error) {
      console.error("project_chat_storage_delete_failed", { provider: "aws-s3", operation: "DeleteObject", errorName: error instanceof Error ? error.name : "UnknownError" });
      throw new Error("The stored attachment could not be deleted.");
    }
  },
};

const PROVIDERS: Record<StorageProvider, StorageAdapter> = { local: localAdapter, "vercel-blob": blobAdapter, "aws-s3": s3Adapter };

export function resolveProjectChatStorageProvider(provider: StorageProvider) {
  return PROVIDERS[provider];
}

/** How a file gets to where it's kept: straight to the bucket with a signed link, or with the message. `provider` is where the website keeps such files, unless it's named. */
export async function createProjectChatAttachmentUploadPlan(
  file: Pick<File, "name" | "type" | "size">,
  provider: StorageProvider = selectUploadProvider({ mimeType: attachmentContentType(file), ...configuredUploadProviders() }),
): Promise<ProjectChatAttachmentUploadPlan> {
  const invalid = validateProjectChatAttachment(file);
  if (invalid) throw new Error("Attachment validation failed before storage.");
  if (provider !== "aws-s3") return { strategy: "multipart", provider };

  const config = s3Config();
  const storedAttachment = s3StoredAttachment(file, config.prefix);
  try {
    const uploadUrl = await signS3Upload(config, { key: storedAttachment.storageKey, type: storedAttachment.fileType, size: storedAttachment.fileSize });
    return {
      strategy: "direct-s3",
      storedAttachment,
      uploadUrl,
      uploadMethod: "PUT",
      uploadHeaders: { "Content-Type": storedAttachment.fileType },
      expiresIn: config.expiresIn,
    };
  } catch (error) {
    console.error("project_chat_storage_upload_url_failed", { provider: "aws-s3", operation: "PutObjectPresign", errorName: error instanceof Error ? error.name : "UnknownError" });
    throw new Error("A secure attachment upload could not be prepared.");
  }
}

/** A file sent straight to the bucket isn't there, or isn't what was announced, so it has to be sent again. */
export class ProjectChatUploadMissingError extends Error {
  constructor() {
    super("The uploaded attachment could not be verified.");
    this.name = "ProjectChatUploadMissingError";
  }
}

/**
 * Throws unless a file sent straight to the bucket is there, all of it. One that isn't what was announced is deleted. One
 * the bucket couldn't be asked about is kept, and the error isn't a ProjectChatUploadMissingError then.
 */
export async function confirmProjectChatDirectUploadedAttachment(attachment: ProjectChatStoredAttachment) {
  // The local folder stands in for the bucket in development and the e2e tests, as it does for the Android app.
  if (attachment.storageProvider === "LOCAL") {
    if ((await localChatFiles.size(attachment.storageKey)) !== attachment.fileSize) throw new ProjectChatUploadMissingError();
    return;
  }
  if (attachment.storageProvider !== "AWS_S3") throw new Error("Only AWS S3 direct uploads can be confirmed.");
  const config = s3Config();
  assertPrefixedKey(attachment.storageKey, config.prefix, "aws-s3");
  try {
    await checkS3Upload(config, { key: attachment.storageKey, type: attachment.fileType, size: attachment.fileSize });
  } catch (error) {
    const missing = saysUploadIsMissing(error);
    if (missing) {
      try {
        await deleteS3File(config, attachment.storageKey);
      } catch (cleanupError) {
        console.error("project_chat_storage_upload_confirm_cleanup_failed", { provider: "aws-s3", operation: "DeleteObject", errorName: cleanupError instanceof Error ? cleanupError.name : "UnknownError" });
      }
    }
    console.error("project_chat_storage_upload_confirm_failed", { provider: "aws-s3", operation: "HeadObject", errorName: error instanceof Error ? error.name : "UnknownError" });
    throw missing ? new ProjectChatUploadMissingError() : new Error("The uploaded attachment could not be verified.");
  }
}

export async function saveProjectChatAttachments(files: File[]): Promise<ProjectChatStoredAttachment[]> {
  const invalid = files.find((file) => validateProjectChatAttachment(file));
  if (invalid) throw new Error("Attachment validation failed before storage.");
  const configured = configuredUploadProviders();
  return Promise.all(files.map((file) => {
    const type = attachmentContentType(file);
    const provider = selectUploadProvider({ mimeType: type, ...configured });
    return resolveProjectChatStorageProvider(provider).upload(file);
  }));
}

/** Total size of the files that the current routing would store in AWS S3. */
export function projectChatS3UploadBytes(files: Pick<File, "name" | "size">[]) {
  if (files.length === 0) return 0;
  const configured = configuredUploadProviders();
  return files.reduce((total, file) => {
    const provider = selectUploadProvider({ mimeType: attachmentContentType(file), ...configured });
    return provider === "aws-s3" ? total + file.size : total;
  }, 0);
}

export async function readProjectChatAttachment(attachment: ProjectChatStoredAttachmentReference, options?: ProjectChatAttachmentReadOptions) {
  return resolveProjectChatStorageProvider(resolveStoredProvider(attachment.storageProvider)).read(attachment, options);
}

export async function deleteProjectChatAttachments(attachments: ProjectChatStoredAttachmentReference[]) {
  await Promise.all(attachments.map((attachment) => resolveProjectChatStorageProvider(resolveStoredProvider(attachment.storageProvider)).delete(attachment)));
}

/**
 * Stores the files that come with a message, then saves it with all of its files. When it can't be saved, those files are
 * deleted again. The ones that were sent ahead of it stay: its next try can bring them along (#764), and if none does,
 * cleanupExpiredProjectChatUploads deletes them.
 */
export async function uploadAndPersistProjectChatAttachments<T>(
  files: File[],
  persist: (attachments: ProjectChatStoredAttachment[]) => Promise<T>,
  preuploadedAttachments: ProjectChatStoredAttachment[] = [],
) {
  let stored: ProjectChatStoredAttachment[] = [];
  try {
    stored = await saveProjectChatAttachments(files);
    return await persist([...preuploadedAttachments, ...stored]);
  } catch (persistenceError) {
    try {
      if (stored.length > 0) await deleteProjectChatAttachments(stored);
    } catch (cleanupError) {
      console.error("project_chat_storage_compensating_delete_failed", {
        operation: "uploadRollback",
        errorName: cleanupError instanceof Error ? cleanupError.name : "UnknownError",
      });
    }
    throw persistenceError;
  }
}
