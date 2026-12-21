// The subject, plain text and HTML of every email the app sends, kept free of
// server-only imports so they can be unit tested. src/lib/email.ts sends them.
//
// Spam filters (#232) look for a complete HTML document next to a plain-text
// part, the same sender and content in both parts, few links, and a short note
// on who sent the email and why. Every email here goes through `htmlDocument`
// and `withFooter` to get those right.
import { invitationHref } from "./auth-links";
import { APP_NAME } from "./email-config";
import { formatInstant } from "./user-time";
import { plural } from "./users-admin-core";

export type EmailContent = { subject: string; text: string; html: string };

const BUTTON_STYLE = "display: inline-block; padding: 10px 14px; border-radius: 8px; color: #ffffff; text-decoration: none;";

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Names are free text; a subject must stay on one line. */
function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function footer(reason: string) {
  return `Sent by ${APP_NAME}. ${reason}`;
}

function withFooter(lines: string[], reason: string) {
  return [...lines, "", "---", footer(reason)].join("\n");
}

function button(label: string, url: string, color = "#2563eb") {
  return `<p><a href="${escapeHtml(url)}" style="${BUTTON_STYLE} background: ${color};">${escapeHtml(label)}</a></p>`;
}

/** A complete HTML document: doctype, language, charset and title, then the body and footer. */
function htmlDocument(subject: string, body: string, reason: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin: 0; padding: 24px; background: #ffffff;">
<div style="max-width: 560px; margin: 0 auto; font-family: Arial, sans-serif; line-height: 1.5; color: #18181b;">
${body.trim()}
<hr style="border: none; border-top: 1px solid #e4e4e7; margin: 24px 0 12px;">
<p style="font-size: 12px; color: #71717a; margin: 0;">${escapeHtml(footer(reason))}</p>
</div>
</body>
</html>
`;
}

function inviterLabel(name: string | null, email: string) {
  return name?.trim() ? `${name.trim()} (${email})` : email;
}

export function projectInvitationEmail({
  to,
  inviterName,
  inviterEmail,
  projectName,
  hasAccount,
  baseUrl,
}: {
  to: string;
  inviterName: string | null;
  inviterEmail: string;
  projectName: string;
  /** Whether `to` already has an account: the link opens log in instead of sign up. */
  hasAccount: boolean;
  baseUrl: string;
}): EmailContent {
  // Only the invitee reads this email, so choosing the page by whether the
  // address has an account tells the inviter nothing.
  const invitationUrl = `${baseUrl}${invitationHref(to, hasAccount)}`;
  // In case they made an account after the invitation was sent.
  const loginUrl = `${baseUrl}${invitationHref(to, true)}`;
  const inviter = inviterLabel(inviterName, inviterEmail);
  const instruction = hasAccount
    ? "Log in with this email address to accept or decline the invitation"
    : "Create an account with this email address to accept or decline the invitation";
  const safety = `For your safety, ${hasAccount ? "this link does" : "these links do"} not automatically accept the invitation.`;
  const reason = `You're getting this because ${inviter} invited this address to a project.`;
  const subject = `${APP_NAME}: invitation to ${oneLine(projectName)}`;

  const text = withFooter(
    [
      `${APP_NAME} project invitation`,
      "",
      `${inviter} invited you to collaborate on ${projectName}.`,
      "",
      `${instruction}:`,
      invitationUrl,
      ...(hasAccount ? [] : ["", "Already have an account? Log in instead:", loginUrl]),
      "",
      safety,
    ],
    reason,
  );

  const html = htmlDocument(
    subject,
    `
<h1 style="font-size: 20px; margin: 0 0 16px;">${escapeHtml(APP_NAME)} project invitation</h1>
<p>${escapeHtml(inviter)} invited you to collaborate on <strong>${escapeHtml(projectName)}</strong>.</p>
<p>${instruction}.</p>
${button(hasAccount ? "Log in to respond" : "Create your account", invitationUrl)}
${hasAccount ? "" : `<p>Already have an account? <a href="${escapeHtml(loginUrl)}" style="color: #2563eb;">Log in instead</a>.</p>`}
<p style="font-size: 13px; color: #52525b;">${safety}</p>
`,
    reason,
  );

  return { subject, text, html };
}

export function passwordResetEmail({ resetUrl }: { resetUrl: string }): EmailContent {
  const subject = `${APP_NAME}: reset your password`;
  const reason = "You're getting this because someone asked to reset the password of the account with this address.";
  const text = withFooter(
    [
      `${APP_NAME} password reset`,
      "",
      "Use this link to reset your password. It expires in 60 minutes:",
      resetUrl,
      "",
      "If you did not request a password reset, you can ignore this email.",
    ],
    reason,
  );
  const html = htmlDocument(
    subject,
    `
<h1 style="font-size: 20px; margin: 0 0 16px;">${escapeHtml(APP_NAME)} password reset</h1>
<p>Use this link to reset your password. It expires in 60 minutes.</p>
${button("Reset password", resetUrl)}
<p style="font-size: 13px; color: #52525b;">If you did not request a password reset, you can ignore this email.</p>
`,
    reason,
  );
  return { subject, text, html };
}

/**
 * How many people signed up in the week that starts on `weekStart` (a Monday, 00:00 UTC), for the
 * app's admins (ADMIN_EMAILS), with a link to the owner-only Users page, which says who they are
 * (#699). src/lib/signup-summary.ts sends it once a week, and never for a week without sign-ups.
 */
export function signupSummaryEmail({ signups, weekStart, usersUrl }: { signups: number; weekStart: Date; usersUrl: string }): EmailContent {
  const sunday = new Date(weekStart.getTime() + 6 * 24 * 60 * 60 * 1000);
  const people = plural(signups, "person", "people");
  const day = (date: Date) => formatInstant(date, "UTC", { month: "short", day: "numeric" });
  const fullDay = (date: Date) => formatInstant(date, "UTC", { weekday: "long", month: "long", day: "numeric" });
  const subject = `${APP_NAME}: ${people} signed up, ${day(weekStart)} to ${day(sunday)}`;
  const heading = `${people} signed up last week`;
  const dates = `From ${fullDay(weekStart)} to ${fullDay(sunday)} (UTC).`;
  const reason = "You're getting this because your address is in ADMIN_EMAILS. It comes once a week, only when someone signed up.";
  const text = withFooter([heading, "", dates, "", "See who they are on the Users page:", usersUrl], reason);
  const html = htmlDocument(
    subject,
    `
<h1 style="font-size: 20px; margin: 0 0 16px;">${escapeHtml(heading)}</h1>
<p>${escapeHtml(dates)}</p>
${button("Open the Users page", usersUrl)}
`,
    reason,
  );
  return { subject, text, html };
}

/**
 * A message someone wrote with Send feedback (#430), for the app's admins (ADMIN_EMAILS), with
 * whether they may be emailed about it and a link to their page on the Users page.
 */
export function feedbackEmail({
  name,
  username,
  email,
  message,
  mayReply,
  userUrl,
}: {
  name: string | null;
  username: string | null;
  email: string;
  message: string;
  mayReply: boolean;
  userUrl: string;
}): EmailContent {
  const who = oneLine(name ?? "") || email;
  const subject = `${APP_NAME}: feedback from ${who}`;
  const reason = "You're getting this because your address is in ADMIN_EMAILS.";
  const reply = mayReply ? `They're happy for you to email them about it at ${email}.` : "They'd rather not be emailed about it.";
  const details = [
    `Name: ${oneLine(name ?? "") || "(none)"}`,
    `Username: ${username ? `@${username}` : "(none yet)"}`,
    `Email: ${email}`,
  ];
  const text = withFooter([`${who} sent feedback:`, "", message, "", reply, "", ...details, "", "Their account is on the Users page:", userUrl], reason);
  const html = htmlDocument(
    subject,
    `
<h1 style="font-size: 20px; margin: 0 0 16px;">Feedback from ${escapeHtml(who)}</h1>
<div style="margin: 0 0 16px; padding: 12px 16px; border: 1px solid #e4e4e7; border-radius: 8px; background: #fafafa; white-space: pre-wrap;">${escapeHtml(message)}</div>
<p>${escapeHtml(reply)}</p>
<p style="margin: 0 0 16px;">${details.map(escapeHtml).join("<br>")}</p>
${button("Open their page", userUrl)}
`,
    reason,
  );
  return { subject, text, html };
}

/**
 * "Confirm your email" with a link that proves the user owns the address
 * (#130). The account can't be used until it's opened (#350).
 */
export function emailVerificationEmail({ verifyUrl }: { verifyUrl: string }): EmailContent {
  const subject = `${APP_NAME}: confirm your email`;
  const reason = "You're getting this because this address was used to sign up.";
  const text = withFooter(
    [
      `Confirm your email for ${APP_NAME}`,
      "",
      `Open this link to confirm this is your email address and start using ${APP_NAME}. It expires in 24 hours:`,
      verifyUrl,
      "",
      "If you didn't create an account, you can ignore this email.",
    ],
    reason,
  );
  const html = htmlDocument(
    subject,
    `
<h1 style="font-size: 20px; margin: 0 0 16px;">Confirm your email for ${escapeHtml(APP_NAME)}</h1>
<p>Confirm this is your email address to start using ${escapeHtml(APP_NAME)}. The link expires in 24 hours.</p>
${button("Confirm email", verifyUrl)}
<p style="font-size: 13px; color: #52525b;">If you didn't create an account, you can ignore this email.</p>
`,
    reason,
  );
  return { subject, text, html };
}
