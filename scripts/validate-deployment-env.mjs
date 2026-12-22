#!/usr/bin/env node
import { createPrivateKey } from "node:crypto";
import "dotenv/config";

const ALLOWED_STORAGE_PROVIDERS = new Set(["local", "vercel-blob", "aws-s3"]);
const ALLOWED_EMAIL_PROVIDERS = new Set(["disabled", "resend", "smtp", "brevo"]);
const BOOLEAN_ENV_NAMES = ["SIGNUP_ENABLED", "GUEST_LOGIN_ENABLED", "PROJECT_CHAT_GUEST_UPLOADS_ENABLED", "AI_FREE_TIER", "ALWAYS_RUN_MIGRATIONS", "MCP_ENABLED", "MOBILE_APP_ENABLED"];
const BYTE_LIMIT_ENV_NAMES = ["PROJECT_CHAT_S3_QUOTA_BYTES", "PROJECT_CHAT_USER_QUOTA_BYTES"];
// Cloudflare R2's free tier is 10 GB-month. Compare against decimal GB, the smaller reading.
const R2_FREE_TIER_BYTES = 10 * 1000 ** 3;

function cleanEnvValue(name) {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : undefined;
}

function isProductionLikeEnvironment() {
  return process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
}

function isVercelProductionEnvironment() {
  return process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production";
}

function addMissing(errors, name) {
  errors.push(`Missing ${name}. Add ${name} as a server-side environment variable before deploying.`);
}

const errors = [];
const warnings = [];
const isProductionLike = isProductionLikeEnvironment();
const isVercelProduction = isVercelProductionEnvironment();

const databaseUrl = cleanEnvValue("DATABASE_URL");
const legacyStorageProvider = cleanEnvValue("PROJECT_CHAT_STORAGE_PROVIDER");
const configuredDefaultStorageProvider = cleanEnvValue("PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER");
const configuredVideoStorageProvider = cleanEnvValue("PROJECT_CHAT_VIDEO_STORAGE_PROVIDER");
const blobToken = cleanEnvValue("BLOB_READ_WRITE_TOKEN");
const emailProvider = cleanEnvValue("EMAIL_PROVIDER")?.toLowerCase();
const resendApiKey = cleanEnvValue("RESEND_API_KEY");
const emailFrom = cleanEnvValue("EMAIL_FROM");

if (!databaseUrl) {
  addMissing(errors, "DATABASE_URL");
}
if (process.env.VERCEL_ENV === "preview" && !cleanEnvValue("PREVIEW_DATABASE_URL")) {
  warnings.push("PREVIEW_DATABASE_URL is not set, so this preview uses the production database and skips migrations. Connect the preview Neon database to the Preview environment.");
}
// CU-04 (#510): meant for one deploy after rolling the database back in place, not to stay on.
if (process.env.VERCEL === "1" && cleanEnvValue("ALWAYS_RUN_MIGRATIONS") === "true") {
  warnings.push("ALWAYS_RUN_MIGRATIONS is true, so every deploy wakes the database to run prisma migrate deploy. Remove it once the database is back up to date.");
}

for (const [name, value] of [
  ["PROJECT_CHAT_STORAGE_PROVIDER", legacyStorageProvider],
  ["PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER", configuredDefaultStorageProvider],
  ["PROJECT_CHAT_VIDEO_STORAGE_PROVIDER", configuredVideoStorageProvider],
]) {
  if (value && !ALLOWED_STORAGE_PROVIDERS.has(value)) errors.push(`Invalid ${name}. Use "local", "vercel-blob", or "aws-s3".`);
}

if (legacyStorageProvider) {
  warnings.push("PROJECT_CHAT_STORAGE_PROVIDER is deprecated. Set PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER and PROJECT_CHAT_VIDEO_STORAGE_PROVIDER; explicit new variables take precedence.");
}
if (isProductionLike && !configuredDefaultStorageProvider && !legacyStorageProvider) {
  addMissing(errors, "PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER");
}

const defaultStorageProvider = configuredDefaultStorageProvider || legacyStorageProvider || "local";
const videoStorageProvider = configuredVideoStorageProvider || legacyStorageProvider || defaultStorageProvider;
const selectedStorageProviders = new Set([defaultStorageProvider, videoStorageProvider]);

if (selectedStorageProviders.has("vercel-blob") && !blobToken) {
  errors.push("Missing BLOB_READ_WRITE_TOKEN for Vercel Blob storage. Add it as a server-side secret environment variable.");
}
if (selectedStorageProviders.has("aws-s3")) {
  if (!cleanEnvValue("AWS_REGION")) addMissing(errors, "AWS_REGION");
  if (!cleanEnvValue("AWS_S3_BUCKET_NAME")) addMissing(errors, "AWS_S3_BUCKET_NAME");
  const accessKey = cleanEnvValue("AWS_ACCESS_KEY_ID");
  const secretKey = cleanEnvValue("AWS_SECRET_ACCESS_KEY");
  if (Boolean(accessKey) !== Boolean(secretKey)) {
    errors.push("Set both AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or omit both to use the AWS default credential provider chain.");
  }
  const forcePathStyle = cleanEnvValue("AWS_S3_FORCE_PATH_STYLE");
  if (forcePathStyle && forcePathStyle !== "true" && forcePathStyle !== "false") {
    errors.push('Invalid AWS_S3_FORCE_PATH_STYLE. Use "true" or "false" if this variable is set.');
  }
  const expiration = cleanEnvValue("AWS_S3_PRESIGNED_URL_EXPIRATION_SECONDS");
  if (expiration && (!Number.isInteger(Number(expiration)) || Number(expiration) < 60 || Number(expiration) > 3600)) {
    errors.push("AWS_S3_PRESIGNED_URL_EXPIRATION_SECONDS must be an integer from 60 through 3600.");
  }
}
if (selectedStorageProviders.has("local") && isProductionLike) {
  const message = 'A project-chat upload route selects "local" in production, but serverless filesystem uploads are not durable. Use "vercel-blob" or "aws-s3" for both production routing targets.';
  if (isVercelProduction) {
    errors.push(message);
  } else {
    warnings.push(message);
  }
}

if (emailProvider !== undefined && !ALLOWED_EMAIL_PROVIDERS.has(emailProvider)) {
  errors.push('Invalid EMAIL_PROVIDER. Omit it, or use "disabled", "resend", "smtp" or "brevo".');
} else if (emailProvider === "smtp") {
  if (!cleanEnvValue("SMTP_USER")) addMissing(errors, "SMTP_USER");
  if (!cleanEnvValue("SMTP_PASS")) {
    errors.push('Missing SMTP_PASS for EMAIL_PROVIDER="smtp". Use a Gmail app password, never the account password, as a server-side secret.');
  }
  const smtpPort = cleanEnvValue("SMTP_PORT");
  if (smtpPort && !/^\d+$/.test(smtpPort)) errors.push("Invalid SMTP_PORT. Use a port number such as 465.");
} else if (emailProvider === "brevo") {
  if (!cleanEnvValue("BREVO_API_KEY")) {
    errors.push('Missing BREVO_API_KEY for EMAIL_PROVIDER="brevo". Add it as a server-side secret environment variable.');
  }
  if (!emailFrom) {
    errors.push('Missing EMAIL_FROM for EMAIL_PROVIDER="brevo". Use a sender address verified in Brevo.');
  }
} else if (emailProvider === "resend") {
  if (!resendApiKey) {
    errors.push('Missing RESEND_API_KEY for EMAIL_PROVIDER="resend". Add it as a server-side secret environment variable.');
  }
  if (!emailFrom) {
    errors.push('Missing EMAIL_FROM for EMAIL_PROVIDER="resend". Add a verified sender address as a server-side environment variable.');
  }
}

// GitHub data on project pages must come from GitHub itself (SMART-12).
if (isVercelProductionEnvironment() && cleanEnvValue("GITHUB_API_URL")) {
  errors.push("GITHUB_API_URL is only for tests. Remove it from Production; the app talks to api.github.com.");
}

// Connecting repositories through the AI Multi app on GitHub (#487) needs all five settings; with none, projects link
// public repositories only. `npm run github-app:create` writes them (README, "Setting up the AI Multi app").
const githubAppNames = ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY"];
const missingGithubApp = githubAppNames.filter((name) => !cleanEnvValue(name));
if (missingGithubApp.length > 0 && missingGithubApp.length < githubAppNames.length) {
  errors.push(`The GitHub App's settings go together. Add ${missingGithubApp.join(", ")}, or remove the others to leave connecting GitHub off.`);
} else if (missingGithubApp.length === 0) {
  if (!/^\d+$/.test(cleanEnvValue("GITHUB_APP_ID"))) {
    errors.push("Invalid GITHUB_APP_ID. Use the App ID from the app's page on GitHub, a number.");
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cleanEnvValue("GITHUB_APP_SLUG"))) {
    errors.push("Invalid GITHUB_APP_SLUG. Use the last part of the app's address, such as ai-multi in github.com/apps/ai-multi.");
  }
  let keyType = null;
  try {
    keyType = createPrivateKey(cleanEnvValue("GITHUB_APP_PRIVATE_KEY").replaceAll("\\n", "\n")).asymmetricKeyType;
  } catch {
    // Reported below.
  }
  if (keyType !== "rsa") {
    errors.push("Invalid GITHUB_APP_PRIVATE_KEY. Use the whole private key GitHub made for the app, from BEGIN to END, with \\n for its line breaks.");
  }
}

// Sign in with Google (#356) needs both halves of the OAuth client; with neither, the button is hidden.
const googleClientId = cleanEnvValue("GOOGLE_CLIENT_ID");
const googleClientSecret = cleanEnvValue("GOOGLE_CLIENT_SECRET");
if (Boolean(googleClientId) !== Boolean(googleClientSecret)) {
  errors.push("Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (from the Google Cloud OAuth client), or neither to leave Google sign-in off.");
} else if (googleClientId && !googleClientId.endsWith(".apps.googleusercontent.com")) {
  errors.push("GOOGLE_CLIENT_ID should end in .apps.googleusercontent.com. Copy the Client ID again from the Google Cloud OAuth client.");
}
// The Android app's Google sign-in (#725): its Android OAuth clients, one per build, in the same project as GOOGLE_CLIENT_ID.
const googleAndroidClientIds = (cleanEnvValue("GOOGLE_ANDROID_CLIENT_IDS") ?? "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);
if (googleAndroidClientIds.some((id) => !id.endsWith(".apps.googleusercontent.com"))) {
  errors.push("GOOGLE_ANDROID_CLIENT_IDS should list client IDs ending in .apps.googleusercontent.com, separated by commas. Copy them from the Android OAuth clients in Google Cloud.");
} else if (googleAndroidClientIds.length > 0 && (!googleClientId || cleanEnvValue("MOBILE_APP_ENABLED") !== "true")) {
  warnings.push("GOOGLE_ANDROID_CLIENT_IDS is set, but the Android app's Google sign-in also needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and MOBILE_APP_ENABLED=\"true\", so the app won't offer it.");
}
if (isVercelProductionEnvironment() && cleanEnvValue("GOOGLE_OAUTH_URL")) {
  errors.push("GOOGLE_OAUTH_URL is only for tests. Remove it from Production; the app talks to Google itself.");
}
// Search Console's HTML tag (#358): only the code inside content="…", not the whole tag.
const siteVerificationCode = cleanEnvValue("GOOGLE_SITE_VERIFICATION");
if (siteVerificationCode && !/^[A-Za-z0-9_-]{20,100}$/.test(siteVerificationCode)) {
  errors.push('GOOGLE_SITE_VERIFICATION should be only the code from Search Console\'s HTML tag, the part inside content="…".');
}

// The free-tier usage page (#286) opens only for these addresses; unset, it's a 404 for everyone.
// The count is printed, never the addresses.
const adminEmails = (cleanEnvValue("ADMIN_EMAILS") ?? "").split(/[\s,;]+/).filter(Boolean);
const invalidAdminEmails = adminEmails.filter((entry) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry));
if (invalidAdminEmails.length > 0) {
  errors.push(
    `ADMIN_EMAILS has ${invalidAdminEmails.length} ${invalidAdminEmails.length === 1 ? "entry" : "entries"} that isn't an email address. List the addresses the admins log in with, separated by commas.`,
  );
}

// This month's Neon compute on the usage page (#498) needs both; without them the page links to
// Neon's dashboard, so a half-set pair is a warning, not a failed build.
const neonApiKey = cleanEnvValue("NEON_API_KEY");
const neonProjectId = cleanEnvValue("NEON_PROJECT_ID");
if (neonApiKey && !neonProjectId) {
  warnings.push("NEON_API_KEY is set without NEON_PROJECT_ID, so the usage page can't read compute. Add the project's ID from Neon's console.");
} else if (neonProjectId && !/^[a-z0-9-]{1,60}$/.test(neonProjectId)) {
  warnings.push("NEON_PROJECT_ID doesn't look like a Neon project ID, such as shiny-wind-028834. Copy it from the project's Settings in Neon's console.");
}

const cronSecret = cleanEnvValue("CRON_SECRET");
if (cronSecret !== undefined && cronSecret.length > 0 && cronSecret.length < 16) {
  errors.push("CRON_SECRET is too short. Use at least 16 random characters, or remove it.");
}

// Browser push (SMART-08) needs both halves of the VAPID key pair; with neither, push is simply off.
const vapidPublicKey = cleanEnvValue("VAPID_PUBLIC_KEY");
const vapidPrivateKey = cleanEnvValue("VAPID_PRIVATE_KEY");
if (Boolean(vapidPublicKey) !== Boolean(vapidPrivateKey)) {
  errors.push("Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (from `npx web-push generate-vapid-keys`), or neither to leave browser notifications off.");
} else if (vapidPublicKey && !/^[A-Za-z0-9_-]{80,100}$/.test(vapidPublicKey)) {
  errors.push("VAPID_PUBLIC_KEY doesn't look like a web-push public key. Copy it again from `npx web-push generate-vapid-keys`.");
}

// The AI assistant (#307) is optional: without a key it's off, and the rule-based planner answers.
const aiProvider = (cleanEnvValue("AI_PROVIDER") || "gemini").toLowerCase();
if (!/^[a-z][a-z0-9-]*$/.test(aiProvider)) {
  errors.push('Invalid AI_PROVIDER. Use a provider name such as "gemini", or remove it for the default.');
} else if (aiProvider === "fake" && process.env.VERCEL === "1") {
  errors.push('AI_PROVIDER="fake" is only for tests. Remove it from Vercel; the assistant uses "gemini".');
} else if ((aiProvider === "anthropic" || aiProvider === "groq") && process.env.VERCEL === "1") {
  // #311: the privacy notice names Gemini as the assistant's provider, and no other yet.
  errors.push(`AI_PROVIDER="${aiProvider}" is for local runs and evaluations until the privacy notice names it. Remove it from Vercel; the assistant uses "gemini".`);
} else if (aiProvider === "gemini" && process.env.VERCEL === "1" && !cleanEnvValue("GEMINI_API_KEY")) {
  warnings.push("GEMINI_API_KEY is not set, so the AI assistant is off here and the rule-based planner answers instead.");
}
const aiModel = cleanEnvValue("AI_MODEL");
if (aiModel && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(aiModel)) {
  errors.push("Invalid AI_MODEL. Use a model code such as gemini-3.1-flash-lite or openai/gpt-oss-120b, or remove it for the default.");
}
for (const name of ["AI_USER_DAILY_REQUESTS", "AI_APP_DAILY_REQUESTS"]) {
  const value = cleanEnvValue(name);
  if (value && (!/^\d+$/.test(value) || Number(value) > 1_000_000)) {
    errors.push(`Invalid ${name}. Use a whole number of model requests a day, such as "400".`);
  }
}
if (aiProvider === "gemini" && cleanEnvValue("AI_FREE_TIER") !== "false" && Number(cleanEnvValue("AI_APP_DAILY_REQUESTS") || 0) > 500) {
  warnings.push("AI_APP_DAILY_REQUESTS is above the ~500 requests a day of Gemini's free tier. Past it, Google answers 429 and the planner takes over.");
}

// AI apps over MCP (#478) and the Android app (#687): each off unless its switch is "true", and then
// their access tokens need a signing secret (src/lib/mcp/access-token.ts), the same one for both.
// Changing the secret ends every access token at once.
const mcpTokenSecret = cleanEnvValue("MCP_TOKEN_SECRET");
const tokenSwitch = ["MCP_ENABLED", "MOBILE_APP_ENABLED"].find((name) => cleanEnvValue(name) === "true");
if (tokenSwitch && !mcpTokenSecret) {
  errors.push(
    `Missing MCP_TOKEN_SECRET for ${tokenSwitch}="true". Generate one with node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))" and add it as a server-side secret.`,
  );
} else if (mcpTokenSecret && mcpTokenSecret.length < 32) {
  errors.push("MCP_TOKEN_SECRET is too short. Use at least 32 random characters.");
}

// Push messages to the Android app (#689): the key file of a service account of the app's Firebase project, as JSON.
// src/lib/mobile/push-core.ts ignores a value it can't use, so check it here, where the owner sees why.
const firebaseServiceAccount = cleanEnvValue("FIREBASE_SERVICE_ACCOUNT");
if (firebaseServiceAccount) {
  let account = null;
  try {
    account = JSON.parse(firebaseServiceAccount);
  } catch {}
  const usable =
    account?.type === "service_account" &&
    typeof account.project_id === "string" &&
    typeof account.client_email === "string" &&
    typeof account.private_key === "string" &&
    account.private_key.includes("PRIVATE KEY");
  if (!usable) {
    errors.push(
      "Invalid FIREBASE_SERVICE_ACCOUNT. Use the whole key file of a service account of the app's Firebase project (Firebase console > Project settings > Service accounts > Generate new private key), as JSON.",
    );
  } else if (cleanEnvValue("MOBILE_APP_ENABLED") !== "true") {
    warnings.push("FIREBASE_SERVICE_ACCOUNT is set, but MOBILE_APP_ENABLED isn't \"true\", so no phone syncs and none gets push messages.");
  }
}
if (isVercelProduction && cleanEnvValue("FCM_API_URL")) {
  errors.push("FCM_API_URL is only for tests. Remove it from Production; the app talks to Firebase itself.");
}

// Live updates (#496): off unless both are set, the Worker's address (read at run time by
// src/lib/realtime-core.ts, which ignores a value it can't use) and the secret it shares with the app.
const realtimeUrl = cleanEnvValue("REALTIME_URL");
const realtimeSecret = cleanEnvValue("REALTIME_SECRET");
if (realtimeUrl && !realtimeSecret) {
  errors.push(
    `REALTIME_URL is set without REALTIME_SECRET. Generate one with node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))", set it in the Worker (npx wrangler secret put REALTIME_SECRET) and here, or remove REALTIME_URL.`,
  );
} else if (realtimeSecret && !realtimeUrl) {
  errors.push("REALTIME_SECRET is set without REALTIME_URL. Add the Worker's address, such as https://ai-multi-realtime.<account>.workers.dev, or remove REALTIME_SECRET.");
}
if (realtimeSecret && realtimeSecret.length < 32) {
  errors.push("REALTIME_SECRET is too short. Use at least 32 random characters.");
}
if (realtimeUrl) {
  let address = null;
  try {
    address = new URL(realtimeUrl);
  } catch {
    // Reported below.
  }
  if (!address || !["http:", "https:"].includes(address.protocol) || address.username || address.password || address.search || address.hash) {
    errors.push("Invalid REALTIME_URL. Use the Worker's address alone, such as https://ai-multi-realtime.<account>.workers.dev.");
  } else if (isVercelProduction && address.protocol !== "https:") {
    errors.push("REALTIME_URL must start with https:// in production, or browsers refuse its socket on an https page.");
  }
}

// Password reset and invitation emails build their links from APP_BASE_URL.
const appBaseUrl = cleanEnvValue("APP_BASE_URL");
if (isVercelProduction && !appBaseUrl) {
  errors.push("Missing APP_BASE_URL. Without it, password reset and invitation links point to http://localhost:3000.");
} else if (appBaseUrl && !/^https?:\/\/[^\s/]+/.test(appBaseUrl)) {
  warnings.push("APP_BASE_URL should be the site's full address, such as https://your-app.vercel.app.");
}

const byteLimits = {};
for (const name of BYTE_LIMIT_ENV_NAMES) {
  const value = cleanEnvValue(name);
  if (!value) continue;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    errors.push(`Invalid ${name}. Use a whole number of bytes, for example "8589934592" for 8 GB.`);
  } else {
    byteLimits[name] = Number(value);
  }
}
if (byteLimits.PROJECT_CHAT_S3_QUOTA_BYTES > R2_FREE_TIER_BYTES) {
  warnings.push("PROJECT_CHAT_S3_QUOTA_BYTES is above Cloudflare R2's 10 GB free tier. Uploads past 10 GB may be billed.");
}

for (const name of BOOLEAN_ENV_NAMES) {
  const value = cleanEnvValue(name);
  if (value !== undefined && value !== "true" && value !== "false") {
    errors.push(`Invalid ${name}. Use "true" or "false" if this variable is set.`);
  }
}

if (warnings.length > 0) {
  console.warn("Deployment environment validation warnings:");
  for (const warning of warnings) {
    console.warn(`- ${warning}`);
  }
  console.warn("");
}

if (errors.length > 0) {
  console.error("Deployment environment validation failed:");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  console.error("\nNo secret values were printed. Fix the variables above and run `npm run validate:deploy-env` again.");
  process.exit(1);
}

console.log("Deployment environment validation passed. No secret values were printed.");
