import assert from "node:assert/strict";
import test from "node:test";
import {
  emailVerificationEmail,
  feedbackEmail,
  passwordResetEmail,
  projectInvitationEmail,
  signupSummaryEmail,
  type EmailContent,
} from "./email-templates";

const baseUrl = "https://app.example.com";

const emails: [string, EmailContent][] = [
  ["verification", emailVerificationEmail({ verifyUrl: `${baseUrl}/verify-email?token=abc` })],
  ["password reset", passwordResetEmail({ resetUrl: `${baseUrl}/reset-password?token=abc` })],
  [
    "invitation, new account",
    projectInvitationEmail({ to: "new@example.com", inviterName: "Dana", inviterEmail: "dana@example.com", projectName: "Capstone", hasAccount: false, baseUrl }),
  ],
  [
    "invitation, existing account",
    projectInvitationEmail({ to: "old@example.com", inviterName: null, inviterEmail: "dana@example.com", projectName: "Capstone", hasAccount: true, baseUrl }),
  ],
  ["sign-up summary", signupSummaryEmail({ signups: 3, weekStart: new Date("2026-12-14T00:00:00Z"), usersUrl: `${baseUrl}/users` })],
  [
    "feedback",
    feedbackEmail({
      name: "Dana Reyes",
      username: "dana",
      email: "dana@example.com",
      message: "The calendar is great.\nCould tasks have colors?",
      mayReply: true,
      userUrl: `${baseUrl}/users/cm123`,
    }),
  ],
];

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1].replace(/&amp;/g, "&"));

test("every email is a complete HTML document titled with its subject", () => {
  for (const [name, email] of emails) {
    assert.match(email.html, /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">/, name);
    assert.ok(email.html.includes(`<title>${email.subject}</title>`), `${name}: title`);
    assert.match(email.html, /<body[^>]*>[\s\S]*<\/body>\n<\/html>\n$/, name);
  }
});

test("every email has a plain-text part with the same links as the HTML", () => {
  for (const [name, email] of emails) {
    assert.ok(email.text.trim().length > 0, `${name}: text part`);
    const links = hrefs(email.html);
    assert.ok(links.length >= 1 && links.length <= 2, `${name}: ${links.length} links`);
    for (const link of links) assert.ok(email.text.includes(link), `${name}: text part lacks ${link}`);
  }
});

test("every email says who sent it and why, in both parts", () => {
  for (const [name, email] of emails) {
    const reason = /Sent by AI Multi\. You're getting this because [^\n]+/.exec(email.text)?.[0];
    assert.ok(reason, `${name}: footer in the text part`);
    assert.ok(email.html.includes(reason.replace(/'/g, "&#39;")), `${name}: same footer in the HTML`);
  }
});

test("subjects start with the app name and stay on one line", () => {
  for (const [name, email] of emails) {
    assert.match(email.subject, /^AI Multi: /, name);
    assert.ok(!/[\r\n]/.test(email.subject), name);
  }
  const multiline = projectInvitationEmail({
    to: "new@example.com",
    inviterName: "Dana",
    inviterEmail: "dana@example.com",
    projectName: "Cap\r\nstone\nlaunch",
    hasAccount: false,
    baseUrl,
  });
  assert.equal(multiline.subject, "AI Multi: invitation to Cap stone launch");
});

test("names from users are escaped in the HTML", () => {
  const email = projectInvitationEmail({
    to: "new@example.com",
    inviterName: '<img src=x onerror="alert(1)">',
    inviterEmail: "dana@example.com",
    projectName: "<script>alert(1)</script>",
    hasAccount: false,
    baseUrl,
  });
  assert.ok(!email.html.includes("<script>"));
  assert.ok(!email.html.includes("<img"));
  assert.ok(email.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(email.html.includes("<title>AI Multi: invitation to &lt;script&gt;alert(1)&lt;/script&gt;</title>"));
});

test("a sign-up summary says how many people signed up and in which week, and links to the Users page (#699)", () => {
  const [, email] = emails[4];
  assert.equal(email.subject, "AI Multi: 3 people signed up, Dec 14 to Dec 20");
  for (const line of ["3 people signed up last week", "From Monday, December 14 to Sunday, December 20 (UTC)."]) {
    assert.ok(email.text.includes(line), line);
    assert.ok(email.html.includes(line), `HTML: ${line}`);
  }
  assert.deepEqual(hrefs(email.html), [`${baseUrl}/users`]);

  const one = signupSummaryEmail({ signups: 1, weekStart: new Date("2026-12-28T00:00:00Z"), usersUrl: `${baseUrl}/users` });
  assert.equal(one.subject, "AI Multi: 1 person signed up, Dec 28 to Jan 3");
  assert.ok(one.text.startsWith("1 person signed up last week\n"));
});

test("a feedback email carries the message, whether a reply is welcome, and who sent it (#430)", () => {
  const [, email] = emails[5];
  assert.equal(email.subject, "AI Multi: feedback from Dana Reyes");
  assert.ok(email.text.startsWith("Dana Reyes sent feedback:\n\nThe calendar is great.\nCould tasks have colors?\n"));
  assert.ok(email.text.includes("They're happy for you to email them about it at dana@example.com."));
  for (const line of ["Name: Dana Reyes", "Username: @dana", "Email: dana@example.com"]) {
    assert.ok(email.text.includes(line), line);
    assert.ok(email.html.includes(line), `HTML: ${line}`);
  }
  // Line breaks survive in the HTML, and the only link is their page.
  assert.ok(email.html.includes("white-space: pre-wrap;\">The calendar is great.\nCould tasks have colors?</div>"));
  assert.deepEqual(hrefs(email.html), [`${baseUrl}/users/cm123`]);

  const quiet = feedbackEmail({ name: null, username: null, email: "pat@example.org", message: "Hi", mayReply: false, userUrl: `${baseUrl}/users/cm456` });
  assert.equal(quiet.subject, "AI Multi: feedback from pat@example.org");
  assert.ok(quiet.text.includes("They'd rather not be emailed about it."));
  assert.ok(!quiet.text.includes("happy for you to email"));

  // The message and the name are free text: escaped in the HTML, the name on one line in the subject.
  const odd = feedbackEmail({
    name: "<b>Eve</b>\r\nBcc: x@example.com",
    username: "eve",
    email: "eve@example.com",
    message: '<script>alert(1)</script><a href="https://evil.example">win</a>',
    mayReply: false,
    userUrl: `${baseUrl}/users/cm789`,
  });
  assert.equal(odd.subject, "AI Multi: feedback from <b>Eve</b> Bcc: x@example.com");
  assert.ok(!odd.html.includes("<script>"));
  assert.ok(!odd.html.includes("<b>Eve</b>"));
  assert.deepEqual(hrefs(odd.html), [`${baseUrl}/users/cm789`]);
});

test("an invitation to a new address also offers log in", () => {
  const [, newAccount] = emails[2];
  const [, existingAccount] = emails[3];
  assert.equal(hrefs(newAccount.html).length, 2);
  assert.ok(newAccount.text.includes("Already have an account? Log in instead:"));
  assert.equal(hrefs(existingAccount.html).length, 1);
  assert.ok(!existingAccount.text.includes("Already have an account?"));
});
