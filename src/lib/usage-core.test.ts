import assert from "node:assert/strict";
import test from "node:test";
import { FREE_TIER_LIMITS, USAGE_DASHBOARDS } from "./free-tier-limits";
import {
  cuHoursFromComputeSeconds,
  emailCountHour,
  emailSending,
  formatBytes,
  formatCuHours,
  formatLimitValue,
  formatUsagePercent,
  last24HoursStart,
  MAX_BACKUP_LIST_PAGES,
  NEON_API_URL,
  NEON_COMPUTE_WARNING_PERCENT,
  neonApiConfig,
  parseNeonCompute,
  projectPeriodUse,
  readNeonCompute,
  summarizeBackups,
  type BackupListPage,
  type NeonRequest,
  USAGE_DANGER_PERCENT,
  USAGE_WARNING_PERCENT,
  usageLevel,
  usageLevelText,
  usagePercent,
} from "./usage-core";

test("the percentage is the share of the limit used, past 100 when over", () => {
  assert.equal(usagePercent(0, 500), 0);
  assert.equal(usagePercent(250, 500), 50);
  assert.equal(usagePercent(500, 500), 100);
  assert.equal(usagePercent(600, 500), 120);
  assert.equal(usagePercent(2.5 * 1000 ** 3, 10 * 1000 ** 3), 25);
});

test("a limit of zero is full once anything is used, and bad numbers count as nothing used", () => {
  // PROJECT_CHAT_S3_QUOTA_BYTES="0" turns uploads off.
  assert.equal(usagePercent(0, 0), 0);
  assert.equal(usagePercent(1, 0), 100);
  assert.equal(usagePercent(-5, 100), 0);
  assert.equal(usagePercent(Number.NaN, 100), 0);
  assert.equal(usagePercent(10, Number.NaN), 100);
});

test("bars turn amber at 70% and red at 90%", () => {
  assert.equal(USAGE_WARNING_PERCENT, 70);
  assert.equal(USAGE_DANGER_PERCENT, 90);
  assert.equal(usageLevel(0), "ok");
  assert.equal(usageLevel(69.99), "ok");
  assert.equal(usageLevel(70), "warning");
  assert.equal(usageLevel(89.99), "warning");
  assert.equal(usageLevel(90), "danger");
  assert.equal(usageLevel(100), "danger");
  assert.equal(usageLevel(250), "danger");
  // From counts, as the page computes them: 350 and 450 of Gmail's 500.
  assert.equal(usageLevel(usagePercent(349, 500)), "ok");
  assert.equal(usageLevel(usagePercent(350, 500)), "warning");
  assert.equal(usageLevel(usagePercent(450, 500)), "danger");
});

test("amber and red bars say so in words too", () => {
  assert.equal(usageLevelText(69), null);
  assert.equal(usageLevelText(70), "Getting close");
  assert.equal(usageLevelText(90), "Nearly full");
  assert.equal(usageLevelText(100), "Over the limit");
  assert.equal(usageLevelText(140), "Over the limit");
});

test("percentages round down, so the text never reads 90% while the bar is amber", () => {
  assert.equal(formatUsagePercent(0), "0%");
  assert.equal(formatUsagePercent(0.004), "<1%");
  assert.equal(formatUsagePercent(0.99), "<1%");
  assert.equal(formatUsagePercent(1), "1%");
  assert.equal(formatUsagePercent(69.9), "69%");
  assert.equal(formatUsagePercent(89.99), "89%");
  assert.equal(formatUsagePercent(90), "90%");
  assert.equal(formatUsagePercent(120.4), "120%");
  assert.equal(formatUsagePercent(Number.NaN), "0%");
});

test("bytes read in decimal units, as the providers count them", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(999), "999 B");
  assert.equal(formatBytes(1000), "1 KB");
  assert.equal(formatBytes(1536), "1.54 KB");
  assert.equal(formatBytes(12_345_678), "12.3 MB");
  assert.equal(formatBytes(123_456_789), "123 MB");
  assert.equal(formatBytes(999_999), "1 MB");
  assert.equal(formatBytes(1000 ** 3), "1 GB");
  // The app's own R2 cap, 8 GiB.
  assert.equal(formatBytes(8 * 1024 ** 3), "8.59 GB");
  assert.equal(formatBytes(10 * 1000 ** 3), "10 GB");
  assert.equal(formatBytes(2 * 1000 ** 5), "2,000 TB");
  assert.equal(formatBytes(-1), "0 B");
});

test("each limit reads in its own unit", () => {
  assert.equal(formatLimitValue(FREE_TIER_LIMITS.r2Storage), "10 GB");
  assert.equal(formatLimitValue(FREE_TIER_LIMITS.neonStorage), "1 GB");
  assert.equal(formatLimitValue(FREE_TIER_LIMITS.gmailDaily), "500");
  assert.equal(formatLimitValue(FREE_TIER_LIMITS.vercelFunctionInvocations), "1,000,000");
});

test("every limit says when it was checked and where", () => {
  for (const [name, limit] of Object.entries(FREE_TIER_LIMITS)) {
    assert.ok(limit.value > 0, name);
    assert.match(limit.checkedOn, /^\d{4}-\d{2}-\d{2}$/, name);
    assert.ok(!Number.isNaN(Date.parse(`${limit.checkedOn}T00:00:00Z`)), name);
    assert.match(limit.source, /^https:\/\//, name);
    assert.ok(limit.plan && limit.label && limit.sourceTitle, name);
  }
  for (const href of Object.values(USAGE_DASHBOARDS)) assert.match(href, /^https:\/\//);
});

test("emails are counted per UTC hour, and the last 24 hours start a full day before this hour", () => {
  const now = new Date("2026-11-15T13:47:12.345Z");
  assert.equal(emailCountHour(now).toISOString(), "2026-11-15T13:00:00.000Z");
  assert.equal(emailCountHour(new Date("2026-11-15T13:00:00.000Z")).toISOString(), "2026-11-15T13:00:00.000Z");
  // The window reaches up to an hour past Gmail's rolling day, so it never undercounts.
  assert.equal(last24HoursStart(now).toISOString(), "2026-11-14T13:00:00.000Z");
  assert.equal(last24HoursStart(new Date("2026-11-01T00:30:00Z")).toISOString(), "2026-10-31T00:00:00.000Z");
});

test("backups add up across list pages, with the newest one's time", async () => {
  const tokens: Array<string | undefined> = [];
  const pages: BackupListPage[] = [
    {
      Contents: [
        { Size: 2_000_000, LastModified: new Date("2026-11-13T07:00:00Z") },
        { Size: 2_500_000, LastModified: new Date("2026-11-15T07:00:00Z") },
      ],
      IsTruncated: true,
      NextContinuationToken: "page-2",
    },
    { Contents: [{ Size: 1_000_000, LastModified: new Date("2026-11-14T07:00:00Z") }, { LastModified: undefined }], IsTruncated: false },
  ];
  const summary = await summarizeBackups(async (token) => {
    tokens.push(token);
    return pages[tokens.length - 1];
  });
  assert.deepEqual(summary, { count: 4, bytes: 5_500_000, newest: new Date("2026-11-15T07:00:00Z") });
  assert.deepEqual(tokens, [undefined, "page-2"]);
});

test("an empty bucket has no backups, and a listing that never ends stops", async () => {
  assert.deepEqual(await summarizeBackups(async () => ({})), { count: 0, bytes: 0, newest: null });
  let calls = 0;
  const endless = await summarizeBackups(async () => {
    calls += 1;
    return { Contents: [{ Size: 10 }], IsTruncated: true, NextContinuationToken: `page-${calls + 1}` };
  });
  assert.equal(calls, MAX_BACKUP_LIST_PAGES);
  assert.equal(endless.count, MAX_BACKUP_LIST_PAGES);
});

test("the daily email limit follows EMAIL_PROVIDER", () => {
  assert.deepEqual(emailSending({}), { status: "off" });
  assert.deepEqual(emailSending({ EMAIL_PROVIDER: "disabled" }), { status: "off" });
  assert.deepEqual(emailSending({ EMAIL_PROVIDER: "carrier-pigeon" }), { status: "off" });
  assert.deepEqual(emailSending({ EMAIL_PROVIDER: "smtp" }), { status: "limited", provider: "Gmail", limit: FREE_TIER_LIMITS.gmailDaily });
  assert.deepEqual(emailSending({ EMAIL_PROVIDER: " SMTP ", SMTP_HOST: "SMTP.gmail.com" }), {
    status: "limited",
    provider: "Gmail",
    limit: FREE_TIER_LIMITS.gmailDaily,
  });
  assert.deepEqual(emailSending({ EMAIL_PROVIDER: "smtp", SMTP_HOST: "mail.example.com" }), { status: "unknown-limit", provider: "mail.example.com" });
  assert.deepEqual(emailSending({ EMAIL_PROVIDER: "brevo" }), { status: "limited", provider: "Brevo", limit: FREE_TIER_LIMITS.brevoDaily });
  assert.deepEqual(emailSending({ EMAIL_PROVIDER: "resend" }), { status: "limited", provider: "Resend", limit: FREE_TIER_LIMITS.resendDaily });
});

// #498: this month's Neon compute, from getProject's compute_time_seconds.

test("CU-hours are Neon's compute seconds over 3,600", () => {
  // compute_time_seconds counts CPU seconds, and a compute unit is 1 CPU.
  assert.equal(cuHoursFromComputeSeconds(3_600), 1);
  assert.equal(cuHoursFromComputeSeconds(360_000), 100);
  // A 0.25 CU compute awake for 8 hours.
  assert.equal(cuHoursFromComputeSeconds(0.25 * 8 * 3_600), 2);
  assert.equal(cuHoursFromComputeSeconds(0), 0);
  assert.equal(cuHoursFromComputeSeconds(-5), 0);
  assert.equal(cuHoursFromComputeSeconds(Number.NaN), 0);
});

test("CU-hours read with three significant digits at most", () => {
  assert.equal(formatCuHours(0), "0");
  assert.equal(formatCuHours(0.4167), "0.42");
  assert.equal(formatCuHours(9.999), "10");
  assert.equal(formatCuHours(12.345), "12.3");
  assert.equal(formatCuHours(99.96), "100");
  assert.equal(formatCuHours(1234.5), "1,235");
  assert.equal(formatCuHours(Number.NaN), "0");
});

test("the compute bar warns from 60%, sooner than the others, and turns red at 90% like them", () => {
  assert.equal(NEON_COMPUTE_WARNING_PERCENT, 60);
  const limit = FREE_TIER_LIMITS.neonCompute.value;
  assert.equal(limit, 100);
  assert.equal(usageLevel(usagePercent(59.9, limit), NEON_COMPUTE_WARNING_PERCENT), "ok");
  assert.equal(usageLevel(usagePercent(60, limit), NEON_COMPUTE_WARNING_PERCENT), "warning");
  assert.equal(usageLevel(usagePercent(90, limit), NEON_COMPUTE_WARNING_PERCENT), "danger");
  assert.equal(usageLevelText(60, NEON_COMPUTE_WARNING_PERCENT), "Getting close");
  assert.equal(usageLevelText(59, NEON_COMPUTE_WARNING_PERCENT), null);
  // The other bars keep 70%.
  assert.equal(usageLevel(60), "ok");
  assert.equal(usageLevelText(60), null);
});

const NOVEMBER = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-01T00:00:00Z") };

test("the projection scales what's used from the days gone to the whole month", () => {
  // 30 CU-hours by the end of Nov 10, a third of November: 90 by its end.
  assert.equal(projectPeriodUse(30, NOVEMBER, new Date("2026-11-11T00:00:00Z")), 90);
  // Halfway through, it doubles.
  assert.equal(projectPeriodUse(45, NOVEMBER, new Date("2026-11-16T00:00:00Z")), 90);
  // At the end, and after it while Neon's period hasn't moved on, it's what's used.
  assert.equal(projectPeriodUse(80, NOVEMBER, NOVEMBER.end), 80);
  assert.equal(projectPeriodUse(80, NOVEMBER, new Date("2026-12-02T00:00:00Z")), 80);
  assert.equal(projectPeriodUse(0, NOVEMBER, new Date("2026-11-20T00:00:00Z")), 0);
});

test("there's no projection in the month's first day, or for a period that makes no sense", () => {
  assert.equal(projectPeriodUse(2, NOVEMBER, new Date("2026-11-01T23:59:59Z")), null);
  assert.equal(projectPeriodUse(2, NOVEMBER, new Date("2026-11-02T00:00:00Z")), 60);
  assert.equal(projectPeriodUse(2, NOVEMBER, new Date("2026-10-31T00:00:00Z")), null);
  assert.equal(projectPeriodUse(2, { start: NOVEMBER.end, end: NOVEMBER.start }, new Date("2026-11-20T00:00:00Z")), null);
  assert.equal(projectPeriodUse(2, { start: new Date("nope"), end: NOVEMBER.end }, new Date("2026-11-20T00:00:00Z")), null);
});

test("Neon's API is read only with both NEON_API_KEY and NEON_PROJECT_ID", () => {
  assert.equal(neonApiConfig({}), null);
  assert.equal(neonApiConfig({ NEON_API_KEY: "key" }), null);
  // Neon's Vercel integration may set the project ID alone.
  assert.equal(neonApiConfig({ NEON_PROJECT_ID: "shiny-wind-028834" }), null);
  assert.equal(neonApiConfig({ NEON_API_KEY: "  ", NEON_PROJECT_ID: "shiny-wind-028834" }), null);
  assert.deepEqual(neonApiConfig({ NEON_API_KEY: " key ", NEON_PROJECT_ID: " shiny-wind-028834 " }), {
    apiKey: "key",
    projectId: "shiny-wind-028834",
  });
});

/** getProject's answer, cut to the fields the page reads (Neon API v2, Project schema). */
function neonProject(project: Record<string, unknown> = {}) {
  return {
    project: {
      id: "shiny-wind-028834",
      compute_time_seconds: 162_000,
      active_time_seconds: 648_000,
      consumption_period_start: "2026-11-01T00:00:00Z",
      consumption_period_end: "2026-12-01T00:00:00Z",
      ...project,
    },
  };
}

test("getProject's answer gives the CU-hours and the billing period", () => {
  assert.deepEqual(parseNeonCompute(neonProject()), {
    cuHours: 45,
    periodStart: new Date("2026-11-01T00:00:00Z"),
    periodEnd: new Date("2026-12-01T00:00:00Z"),
  });
  // Active time is wall-clock time, not CU-hours, so it isn't what's counted.
  assert.equal(parseNeonCompute(neonProject({ active_time_seconds: 0 }))?.cuHours, 45);
});

test("an answer without the fields, or with others in their place, reads as nothing", () => {
  for (const body of [
    null,
    "oops",
    {},
    { project: null },
    neonProject({ compute_time_seconds: undefined }),
    neonProject({ compute_time_seconds: "162000" }),
    neonProject({ compute_time_seconds: -1 }),
    neonProject({ consumption_period_start: undefined }),
    neonProject({ consumption_period_end: "not a date" }),
    neonProject({ consumption_period_end: "2026-11-01T00:00:00Z" }),
  ]) {
    assert.equal(parseNeonCompute(body), null, JSON.stringify(body));
  }
});

test("Neon's API is asked for the project with the key as a bearer token", async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const request: NeonRequest = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return Response.json(neonProject());
  };
  const compute = await readNeonCompute({ apiKey: "secret-key", projectId: "shiny-wind-028834" }, request);
  assert.equal(compute?.cuHours, 45);
  assert.deepEqual(calls, [
    {
      url: `${NEON_API_URL}/projects/shiny-wind-028834`,
      headers: { Accept: "application/json", Authorization: "Bearer secret-key" },
    },
  ]);
  assert.equal(NEON_API_URL, "https://console.neon.tech/api/v2");
});

test("when Neon refuses, fails or answers something else, there's nothing to show, and the key isn't logged", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const config = { apiKey: "secret-key", projectId: "shiny-wind-028834" };
  const answers: NeonRequest[] = [
    async () => new Response("Unauthorized", { status: 401 }),
    async () => new Response("Not found", { status: 404 }),
    async () => new Response("Too many requests", { status: 429 }),
    async () => new Response("<html>", { status: 200 }),
    async () => Response.json({ project: { id: "shiny-wind-028834" } }),
    async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    },
  ];
  for (const request of answers) assert.equal(await readNeonCompute(config, request), null);
  assert.equal(warn.mock.callCount(), answers.length);
  for (const call of warn.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), /secret-key/);
});
