import "server-only";

import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { BACKUP_PREFIX } from "@/lib/database-backup-core";
import { recentEmailCounts, type RecentEmailCounts } from "@/lib/email-counts";
import { prisma } from "@/lib/prisma";
import { projectChatQuotaConfig, projectChatS3TotalBytes } from "@/lib/project-chat-quota";
import { configuredUploadProviders, projectChatS3Target } from "@/lib/project-chat-storage";
import {
  emailSending,
  neonApiConfig,
  projectPeriodUse,
  readNeonCompute,
  summarizeBackups,
  type BackupSummary,
  type EmailSending,
} from "@/lib/usage-core";

export type UsageReport = {
  measuredAt: Date;
  storage:
    | {
        status: "r2";
        /** Saved attachments plus pending direct uploads, as the upload cap counts them. */
        attachmentBytes: number;
        /** The app's own cap on those bytes (PROJECT_CHAT_S3_QUOTA_BYTES). */
        attachmentCapBytes: number;
        /** Null when the bucket couldn't be listed. */
        backups: BackupSummary | null;
      }
    | { status: "none"; providers: string[] };
  databaseBytes: number;
  /** This month's compute from Neon's API (#498), when NEON_API_KEY and NEON_PROJECT_ID are set. */
  compute:
    | { status: "not-configured" }
    | { status: "unavailable" }
    | {
        status: "measured";
        cuHours: number;
        /** Where the month ends up at this pace; null in its first day. */
        projectedCuHours: number | null;
        /** When Neon's count starts over. */
        periodEnd: Date;
      };
  email: { sending: EmailSending; counts: RecentEmailCounts };
  totals: { accounts: number; guests: number; projects: number; attachments: number };
};

/** The database backups in the bucket (#195): one list request, since only the newest 30 are kept. */
function listBackups({ bucket, client }: NonNullable<ReturnType<typeof projectChatS3Target>>): Promise<BackupSummary> {
  return summarizeBackups((token) => client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: BACKUP_PREFIX, ContinuationToken: token })));
}

async function storageUsage(): Promise<UsageReport["storage"]> {
  const target = projectChatS3Target();
  if (!target) {
    const { defaultProvider, videoProvider } = configuredUploadProviders();
    return { status: "none", providers: [...new Set([defaultProvider, videoProvider])] };
  }
  const [attachmentBytes, backups] = await Promise.all([
    projectChatS3TotalBytes(prisma),
    listBackups(target).catch((error: unknown) => {
      console.warn("usage_backup_list_failed", { error: error instanceof Error ? error.name : "UnknownError" });
      return null;
    }),
  ]);
  return { status: "r2", attachmentBytes, attachmentCapBytes: projectChatQuotaConfig().totalBytes, backups };
}

/** Neon's answer is kept for 10 minutes (Next.js data cache), so reloading the page doesn't ask again. */
const NEON_CACHE_SECONDS = 600;
const NEON_TIMEOUT_MS = 5_000;

async function computeUsage(now: Date): Promise<UsageReport["compute"]> {
  const config = neonApiConfig(process.env);
  if (!config) return { status: "not-configured" };
  const compute = await readNeonCompute(config, (url, init) =>
    fetch(url, { ...init, signal: AbortSignal.timeout(NEON_TIMEOUT_MS), next: { revalidate: NEON_CACHE_SECONDS } }),
  );
  if (!compute) return { status: "unavailable" };
  return {
    status: "measured",
    cuHours: compute.cuHours,
    projectedCuHours: projectPeriodUse(compute.cuHours, { start: compute.periodStart, end: compute.periodEnd }, now),
    periodEnd: compute.periodEnd,
  };
}

/**
 * Everything the free-tier usage page shows (#286), measured now: a few counts and sums, the
 * database's size, one R2 list request and, at most every 10 minutes, one request to Neon's API.
 * Nothing polls; it runs only when the page opens.
 */
export async function getUsageReport(now = new Date()): Promise<UsageReport> {
  const [storage, compute, [{ bytes: databaseBytes }], counts, accounts, guests, projects, attachments] = await Promise.all([
    storageUsage(),
    computeUsage(now),
    prisma.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database()) AS bytes`,
    recentEmailCounts(prisma, now),
    prisma.user.count({ where: { isGuest: false } }),
    prisma.user.count({ where: { isGuest: true } }),
    prisma.project.count(),
    prisma.projectCommentAttachment.count(),
  ]);

  return {
    measuredAt: now,
    storage,
    databaseBytes: Number(databaseBytes),
    compute,
    email: { sending: emailSending(process.env), counts },
    totals: { accounts, guests, projects, attachments },
  };
}
