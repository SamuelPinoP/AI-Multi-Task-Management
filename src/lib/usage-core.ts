import { parseEmailProvider } from "@/lib/email-config";
import { FREE_TIER_LIMITS, type FreeTierLimit } from "@/lib/free-tier-limits";

/** The free-tier usage page's arithmetic (#286): how full each limit is, and when to warn. */

/** A bar turns amber from this share of its limit... */
export const USAGE_WARNING_PERCENT = 70;
/** ...and red from this one. */
export const USAGE_DANGER_PERCENT = 90;
/** Past its compute limit Neon suspends the database until the month's count starts over, so that bar warns sooner (#498). */
export const NEON_COMPUTE_WARNING_PERCENT = 60;

export type UsageLevel = "ok" | "warning" | "danger";

/** How much of `limit` is used, in percent, past 100 when over. A limit of 0 is full once anything is used. */
export function usagePercent(used: number, limit: number) {
  const safeUsed = Number.isFinite(used) && used > 0 ? used : 0;
  if (!(Number.isFinite(limit) && limit > 0)) return safeUsed > 0 ? 100 : 0;
  return (safeUsed / limit) * 100;
}

export function usageLevel(percent: number, warningPercent = USAGE_WARNING_PERCENT): UsageLevel {
  if (percent >= USAGE_DANGER_PERCENT) return "danger";
  if (percent >= warningPercent) return "warning";
  return "ok";
}

/** The words beside an amber or red bar, so the color is never the only sign. */
export function usageLevelText(percent: number, warningPercent = USAGE_WARNING_PERCENT) {
  if (percent >= 100) return "Over the limit";
  if (percent >= USAGE_DANGER_PERCENT) return "Nearly full";
  if (percent >= warningPercent) return "Getting close";
  return null;
}

/**
 * The percentage as the page writes it: whole numbers rounded down, so a bar never reads "90%"
 * while it's still amber, and "<1%" for a sliver that isn't nothing.
 */
export function formatUsagePercent(percent: number) {
  if (!(percent > 0)) return "0%";
  if (percent < 1) return "<1%";
  return `${Math.floor(percent)}%`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Three significant digits at most: "8.59", "12.3", "123". Whole bytes have no decimals. */
function fractionDigits(value: number, unit: number) {
  if (unit === 0) return 0;
  return value < 10 ? 2 : value < 100 ? 1 : 0;
}

/** Bytes in decimal units, as the providers count them: "8.59 GB", "123 MB", "0 B". */
export function formatBytes(bytes: number) {
  let value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let unit = 0;
  // Compare the rounded value, so 999,999 bytes reads "1 MB" rather than "1,000 KB".
  while (unit < BYTE_UNITS.length - 1 && Number(value.toFixed(fractionDigits(value, unit))) >= 1000) {
    value /= 1000;
    unit += 1;
  }
  return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: fractionDigits(value, unit) }).format(value)} ${BYTE_UNITS[unit]}`;
}

export function formatCount(value: number) {
  return new Intl.NumberFormat("en-US").format(value);
}

/** CU-hours to three significant digits at most, like bytes: "0.42", "12.3", "100". */
export function formatCuHours(value: number) {
  const safeValue = Number.isFinite(value) && value > 0 ? value : 0;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: safeValue < 10 ? 2 : safeValue < 100 ? 1 : 0 }).format(safeValue);
}

/** A limit's value in its own unit: "10 GB", "1,000,000". */
export function formatLimitValue(limit: Pick<FreeTierLimit, "value" | "unit">) {
  return limit.unit === "bytes" ? formatBytes(limit.value) : formatCount(limit.value);
}

const HOUR_MS = 60 * 60 * 1000;

/** The start of the UTC hour `instant` falls in: emails are counted per hour (EmailHourlyCount). */
export function emailCountHour(instant: Date) {
  return new Date(Math.floor(instant.getTime() / HOUR_MS) * HOUR_MS);
}

/**
 * The first hour that counts as "the last 24 hours": the current hour and the 24 before it. The
 * window may reach up to an hour further back than Gmail's, so it overcounts rather than miss.
 */
export function last24HoursStart(now: Date) {
  return new Date(emailCountHour(now).getTime() - 24 * HOUR_MS);
}

export type BackupSummary = { count: number; bytes: number; newest: Date | null };

/** One page of an S3 listing, as ListObjectsV2 answers. */
export type BackupListPage = {
  Contents?: Array<{ Size?: number; LastModified?: Date }>;
  IsTruncated?: boolean;
  NextContinuationToken?: string;
};

/** 30 backups fit in one page of 1,000 keys; this only stops a listing that never ends. */
export const MAX_BACKUP_LIST_PAGES = 5;

/** The database backups (#195) in the bucket: how many, their bytes, and the newest. */
export async function summarizeBackups(listPage: (token: string | undefined) => Promise<BackupListPage>): Promise<BackupSummary> {
  const summary: BackupSummary = { count: 0, bytes: 0, newest: null };
  let token: string | undefined;
  for (let page = 0; page < MAX_BACKUP_LIST_PAGES; page += 1) {
    const listing = await listPage(token);
    for (const item of listing.Contents ?? []) {
      summary.count += 1;
      summary.bytes += item.Size ?? 0;
      if (item.LastModified && (!summary.newest || item.LastModified > summary.newest)) summary.newest = item.LastModified;
    }
    token = listing.IsTruncated ? listing.NextContinuationToken : undefined;
    if (!token) break;
  }
  return summary;
}

export type EmailSending =
  | { status: "off" }
  /** A provider whose daily limit the page knows. */
  | { status: "limited"; provider: string; limit: FreeTierLimit }
  /** Sending works, but through a server whose limit isn't in FREE_TIER_LIMITS. */
  | { status: "unknown-limit"; provider: string };

/** Which daily email limit applies, from EMAIL_PROVIDER (and SMTP_HOST, which defaults to Gmail). */
export function emailSending(env: Record<string, string | undefined>): EmailSending {
  const provider = parseEmailProvider(env.EMAIL_PROVIDER);
  if (provider === "disabled" || provider === "invalid") return { status: "off" };
  if (provider === "brevo") return { status: "limited", provider: "Brevo", limit: FREE_TIER_LIMITS.brevoDaily };
  if (provider === "resend") return { status: "limited", provider: "Resend", limit: FREE_TIER_LIMITS.resendDaily };
  const host = env.SMTP_HOST?.trim().toLowerCase() || "smtp.gmail.com";
  return host === "smtp.gmail.com"
    ? { status: "limited", provider: "Gmail", limit: FREE_TIER_LIMITS.gmailDaily }
    : { status: "unknown-limit", provider: host };
}

/** Where Neon's API lives. It's the control plane, not the database, so reading it never wakes the compute. */
export const NEON_API_URL = "https://console.neon.tech/api/v2";

export type NeonApiConfig = { apiKey: string; projectId: string };

/** NEON_API_KEY and NEON_PROJECT_ID (#498). Without both, the page links to Neon's dashboard instead. */
export function neonApiConfig(env: Record<string, string | undefined>): NeonApiConfig | null {
  const apiKey = env.NEON_API_KEY?.trim();
  const projectId = env.NEON_PROJECT_ID?.trim();
  return apiKey && projectId ? { apiKey, projectId } : null;
}

const SECONDS_PER_HOUR = 60 * 60;

/**
 * CU-hours from Neon's `compute_time_seconds`, which counts CPU seconds: an endpoint using 1 CPU
 * for 1 second adds 1, and one using 2 CPUs adds 2. A compute unit is 1 CPU, so that is CU-seconds.
 */
export function cuHoursFromComputeSeconds(seconds: number) {
  return Number.isFinite(seconds) && seconds > 0 ? seconds / SECONDS_PER_HOUR : 0;
}

export type NeonCompute = { cuHours: number; periodStart: Date; periodEnd: Date };

function isoDate(value: unknown) {
  const date = typeof value === "string" ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

/**
 * The compute used so far in Neon's current billing period, from getProject's answer
 * (`{ project: { compute_time_seconds, consumption_period_start, consumption_period_end } }`).
 * Null for anything else, so a changed answer falls back to the dashboard link.
 */
export function parseNeonCompute(body: unknown): NeonCompute | null {
  const project = body && typeof body === "object" ? (body as { project?: unknown }).project : null;
  if (!project || typeof project !== "object") return null;
  const { compute_time_seconds: seconds, consumption_period_start: start, consumption_period_end: end } = project as Record<string, unknown>;
  const periodStart = isoDate(start);
  const periodEnd = isoDate(end);
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return null;
  if (!periodStart || !periodEnd || periodEnd <= periodStart) return null;
  return { cuHours: cuHoursFromComputeSeconds(seconds), periodStart, periodEnd };
}

/** Sends one request; the server passes fetch with its cache settings, and the tests a stand-in. */
export type NeonRequest = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

/**
 * This billing period's compute, from Neon's API (#498). Null when Neon doesn't answer, refuses
 * the key or answers something unexpected. The log names only the status, never the key.
 */
export async function readNeonCompute({ apiKey, projectId }: NeonApiConfig, request: NeonRequest): Promise<NeonCompute | null> {
  try {
    const response = await request(`${NEON_API_URL}/projects/${encodeURIComponent(projectId)}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
    });
    if (!response.ok) {
      console.warn("usage_neon_failed", { status: response.status });
      return null;
    }
    const compute = parseNeonCompute(await response.json());
    if (!compute) console.warn("usage_neon_failed", { status: response.status, error: "UnexpectedAnswer" });
    return compute;
  } catch (error) {
    console.warn("usage_neon_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    return null;
  }
}

const DAY_MS = 24 * HOUR_MS;

/**
 * Where the period's use ends up if the pace so far holds: what's used, scaled from the time gone
 * to the whole period. Null in its first day, when a few busy hours would read as a month's spike.
 */
export function projectPeriodUse(used: number, period: { start: Date; end: Date }, now: Date): number | null {
  const length = period.end.getTime() - period.start.getTime();
  const elapsed = Math.min(now.getTime() - period.start.getTime(), length);
  if (!(length > 0) || !(elapsed >= DAY_MS)) return null;
  const safeUsed = Number.isFinite(used) && used > 0 ? used : 0;
  return safeUsed * (length / elapsed);
}
