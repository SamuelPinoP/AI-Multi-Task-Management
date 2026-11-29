import crypto from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { DEMO_NOW } from "./screenshots-core.mjs";

/*
 * The demo workspace the README screenshots show (#295): four projects, tasks due around today,
 * today's events, notes, and two shared projects with chat. The people are made up and their
 * addresses are on example.test, a domain reserved for testing (RFC 2606).
 *
 * Every id and time is fixed, so the pictures don't change between runs: avatar colors come from
 * user ids, and the pages sort by time. Times are relative to DEMO_NOW, Wednesday, November 18, 2026,
 * at 9:41 AM in New York, and every time a page shows is set here, never left to the database.
 */

/** New York is 5 hours behind UTC on every day the demo uses (daylight saving time ended on November 1). */
const NEW_YORK_UTC_OFFSET_HOURS = 5;
const today = new Date(DEMO_NOW);
const [YEAR, MONTH, DATE] = [today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()];

function hoursAndMinutes(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return { hours, minutes };
}

/** An instant: `time` in New York, `days` from today. */
function at(days: number, time: string) {
  const { hours, minutes } = hoursAndMinutes(time);
  return new Date(Date.UTC(YEAR, MONTH, DATE + days, hours + NEW_YORK_UTC_OFFSET_HOURS, minutes));
}

/** An event time, stored as the wall clock in UTC (src/lib/event-time.ts): 9:00 AM is 09:00Z. */
function wall(days: number, time: string) {
  const { hours, minutes } = hoursAndMinutes(time);
  return new Date(Date.UTC(YEAR, MONTH, DATE + days, hours, minutes));
}

/** A due date, stored as midnight UTC (src/lib/task-date-buckets.ts). */
function day(days: number) {
  return new Date(Date.UTC(YEAR, MONTH, DATE + days));
}

export const DEMO_PEOPLE = {
  maya: { id: "demo-user-maya", name: "Maya Chen", username: "maya", email: "maya@example.test" },
  jordan: { id: "demo-user-jordan", name: "Jordan Reyes", username: "jordan", email: "jordan@example.test" },
  sam: { id: "demo-user-sam", name: "Sam Okafor", username: "sam", email: "sam@example.test" },
} as const;

const { maya, jordan, sam } = DEMO_PEOPLE;

export const DEMO_PROJECTS = {
  website: {
    id: "demo-project-website",
    /** The sidebar and Home list projects by when they last changed. */
    updatedAt: at(0, "09:36"),
    name: "Website relaunch",
    description: "The new marketing site and docs, live on December 1.",
    color: "#0f9488",
    priority: "HIGH",
  },
  app: {
    id: "demo-project-app",
    updatedAt: at(-1, "17:46"),
    name: "Mobile app 2.0",
    description: "Offline mode and a faster start for the 2.0 release.",
    color: "#d97706",
    priority: "MEDIUM",
  },
  research: {
    id: "demo-project-research",
    updatedAt: at(-2, "16:20"),
    name: "Customer research",
    description: "Twelve interviews about how small teams plan their week.",
    color: "#7c3aed",
    priority: "MEDIUM",
  },
  offsite: {
    id: "demo-project-offsite",
    updatedAt: at(-3, "12:45"),
    name: "Team offsite",
    description: "Two days in Lisbon in January.",
    color: "#db2777",
    priority: "LOW",
  },
} as const satisfies Record<string, Omit<Prisma.ProjectCreateManyInput, "userId"> & { id: string }>;

const { website, app, research, offsite } = DEMO_PROJECTS;

/** The shared projects' members besides their owner, Maya. */
const MEMBERS = [
  { id: "demo-member-website-jordan", projectId: website.id, userId: jordan.id, name: jordan.name, email: jordan.email, role: "EDITOR", createdAt: at(-20, "10:00") },
  { id: "demo-member-app-sam", projectId: app.id, userId: sam.id, name: sam.name, email: sam.email, role: "EDITOR", createdAt: at(-18, "14:00") },
] satisfies Prisma.ProjectMemberCreateManyInput[];

type DemoTask = {
  title: string;
  project?: { id: string };
  status?: "TODO" | "IN_PROGRESS" | "DONE";
  priority?: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  due?: number;
  done?: Date;
  assignee?: string;
  createdAt: Date;
};

/** Tasks in the order they were made. Their numbers count up from AM-128, as if older tasks came before them. */
const TASKS: DemoTask[] = [
  { title: "Draft the launch plan", project: website, status: "DONE", priority: "HIGH", done: at(-12, "16:00"), createdAt: at(-19, "09:30") },
  { title: "Write the research brief", project: research, status: "DONE", priority: "MEDIUM", done: at(-10, "14:20"), createdAt: at(-16, "11:00") },
  { title: "Set up the beta testers list", project: app, status: "DONE", priority: "LOW", done: at(-8, "10:15"), createdAt: at(-15, "15:45") },
  { title: "Pick the new color palette", project: website, status: "DONE", priority: "MEDIUM", done: at(-5, "15:20"), createdAt: at(-12, "09:15") },
  { title: "Send the interview invites", project: research, status: "DONE", priority: "HIGH", done: at(-4, "11:05"), createdAt: at(-11, "10:30") },
  { title: "Expense the conference tickets", status: "DONE", priority: "LOW", done: at(-3, "16:40"), createdAt: at(-10, "08:50") },
  { title: "Compress the hero images", project: website, status: "DONE", priority: "LOW", done: at(-1, "17:10"), createdAt: at(-9, "13:00") },
  { title: "Fix the signup form on Safari", project: website, priority: "HIGH", due: -1, createdAt: at(-8, "11:20") },
  { title: "Write the launch announcement", project: website, status: "IN_PROGRESS", priority: "HIGH", due: 0, createdAt: at(-8, "11:30") },
  { title: "Review the pricing page copy", project: website, priority: "MEDIUM", due: 0, assignee: "demo-member-website-jordan", createdAt: at(-7, "09:40") },
  { title: "Set up redirects from the old docs", project: website, priority: "MEDIUM", due: 1, createdAt: at(-7, "10:00") },
  { title: "Move the blog to the new site", project: website, priority: "LOW", due: 6, createdAt: at(-6, "14:15") },
  { title: "Fix the crash on the settings screen", project: app, status: "DONE", priority: "URGENT", done: at(0, "08:55"), createdAt: at(-6, "09:10") },
  { title: "Test offline sync on Android", project: app, status: "IN_PROGRESS", priority: "HIGH", due: 0, createdAt: at(-5, "10:45") },
  { title: "Ship beta 2.0.3 to testers", project: app, priority: "MEDIUM", due: 2, assignee: "demo-member-app-sam", createdAt: at(-5, "11:00") },
  { title: "Update the App Store screenshots", project: app, priority: "LOW", due: 5, createdAt: at(-4, "15:30") },
  { title: "Summarize the first five interviews", project: research, priority: "MEDIUM", due: 1, createdAt: at(-4, "16:00") },
  { title: "Book a room for the readout", project: research, priority: "LOW", due: 7, createdAt: at(-3, "09:20") },
  { title: "Compare hotel quotes", project: offsite, priority: "MEDIUM", due: 2, createdAt: at(-3, "12:10") },
  { title: "Draft the offsite agenda", project: offsite, priority: "LOW", createdAt: at(-2, "10:05") },
  { title: "Plan next week's sprint", priority: "MEDIUM", due: 0, createdAt: at(-2, "17:30") },
  { title: "Renew my passport", priority: "LOW", due: 9, createdAt: at(-1, "19:00") },
  { title: "Answer the design survey", status: "DONE", priority: "LOW", done: at(-2, "12:30"), createdAt: at(-2, "12:00") },
  { title: "Prepare the design review slides", project: website, status: "DONE", priority: "MEDIUM", done: at(-1, "11:45"), createdAt: at(-3, "15:00") },
];

const FIRST_TASK_NUMBER = 128;

const EVENTS = [
  { id: "demo-event-standup", title: "Standup", project: website, start: wall(0, "09:30"), end: wall(0, "09:45"), createdAt: at(-14, "09:00") },
  { id: "demo-event-review", title: "Design review", project: website, location: "Room 4B", start: wall(0, "11:00"), end: wall(0, "12:00"), createdAt: at(-1, "10:20") },
  { id: "demo-event-lunch", title: "Lunch with Jordan", start: wall(0, "12:30"), end: wall(0, "13:30"), createdAt: at(-2, "18:00") },
  { id: "demo-event-interview", title: "Customer interview #6", project: research, start: wall(0, "15:00"), end: wall(0, "15:45"), createdAt: at(-4, "16:10") },
  { id: "demo-event-planning", title: "Sprint planning", project: app, start: wall(1, "10:00"), end: wall(1, "11:00"), createdAt: at(-6, "09:00") },
  { id: "demo-event-beta", title: "Beta 2.0.3 goes out", project: app, start: wall(2, "00:00"), allDay: true, createdAt: at(-5, "11:05") },
  { id: "demo-event-dentist", title: "Dentist", location: "Main St", start: wall(3, "08:30"), end: wall(3, "09:15"), createdAt: at(-9, "20:00") },
];

const NOTES = [
  {
    id: "demo-note-checklist",
    title: "Launch checklist",
    project: website,
    content: "- Redirects from the old docs\n- Pricing page copy signed off\n- Status page linked in the footer\n- Announcement post scheduled for 9 AM",
    createdAt: at(-6, "10:00"),
    updatedAt: at(0, "08:40"),
  },
  {
    id: "demo-note-questions",
    title: "Interview questions",
    project: research,
    content: "1. Walk me through how you planned last week.\n2. Where do tasks live before they're on a list?\n3. What makes you skip a planning session?",
    createdAt: at(-9, "15:00"),
    updatedAt: at(-4, "16:20"),
  },
  {
    id: "demo-note-offsite",
    title: "Offsite ideas",
    project: offsite,
    content: "A half day for the roadmap, a walking tour, one evening with no laptops.",
    createdAt: at(-3, "12:30"),
    updatedAt: at(-3, "12:45"),
  },
  {
    id: "demo-note-review",
    title: "Weekly review",
    content: "Wins: crash fixed, palette chosen. Next: launch post, offline sync, interviews summary.",
    createdAt: at(-1, "18:00"),
    updatedAt: at(-1, "18:20"),
  },
];

/** Team chat. Maya has read up to 9:12 AM in Website relaunch, so Jordan's last two messages are new. */
const MESSAGES = [
  { project: website, from: jordan, at: at(-1, "16:12"), message: "Pricing page copy is in the doc. Can you take a look tomorrow morning?" },
  { project: website, from: maya, at: at(-1, "16:20"), message: "Will do first thing. Thanks!" },
  { project: website, from: maya, at: at(0, "08:52"), message: "Morning! The hero images are compressed, and the home page loads in 1.2 s now." },
  { project: website, from: jordan, at: at(0, "09:05"), message: "Nice. I'll take the Safari signup bug after standup." },
  { project: website, from: maya, at: at(0, "09:10"), message: "Great. Design review is at 11, I'll bring the new palette." },
  { project: website, from: jordan, at: at(0, "09:34"), message: "Pricing copy looks good to me, two small notes in the doc." },
  { project: website, from: jordan, at: at(0, "09:36"), message: "The redirects from the old docs are ready for review too." },
  { project: app, from: sam, at: at(-1, "17:40"), message: "Beta 2.0.3 is green on CI. I'll send it to testers on Friday." },
  { project: app, from: maya, at: at(-1, "17:46"), message: "Perfect, thanks Sam. I'll finish the offline sync tests first." },
];

const CHAT_READS = [
  { projectId: website.id, lastReadAt: at(0, "09:12") },
  { projectId: app.id, lastReadAt: at(-1, "17:46") },
];

const ACTIVITY: Prisma.ActivityCreateManyInput[] = [
  { userId: maya.id, action: "CREATED_PROJECT", message: `Created project: “${offsite.name}”`, entityType: "PROJECT", entityId: offsite.id, projectId: offsite.id, createdAt: at(-3, "12:00") },
  { userId: maya.id, action: "CREATED_NOTE", message: "Created note: “Offsite ideas”", entityType: "NOTE", entityId: "demo-note-offsite", projectId: offsite.id, createdAt: at(-3, "12:30") },
  { userId: maya.id, action: "CREATED_EVENT", message: "Created event: “Design review”", entityType: "EVENT", entityId: "demo-event-review", projectId: website.id, createdAt: at(-1, "10:20") },
  { userId: maya.id, action: "COMPLETED_TASK", message: "Completed task: “Prepare the design review slides”", entityType: "TASK", projectId: website.id, createdAt: at(-1, "11:45") },
  { userId: maya.id, action: "COMPLETED_TASK", message: "Completed task: “Compress the hero images”", entityType: "TASK", projectId: website.id, createdAt: at(-1, "17:10") },
  { userId: maya.id, action: "COMPLETED_TASK", message: "Completed task: “Fix the crash on the settings screen”", entityType: "TASK", projectId: app.id, createdAt: at(0, "08:55") },
  { userId: jordan.id, action: "UPDATED_TASK", message: "Updated task: “Review the pricing page copy”", entityType: "TASK", projectId: website.id, createdAt: at(0, "09:33") },
];

/** Builds the session cookie for Maya: the token goes to the browser, its SHA-256 to the database (src/lib/auth.ts). */
export function newSessionToken() {
  const token = crypto.randomBytes(32).toString("hex");
  return { token, stored: crypto.createHash("sha256").update(token).digest("hex") };
}

/** Every email address the demo workspace stores. */
export function demoEmails() {
  return [...Object.values(DEMO_PEOPLE).map((person) => person.email), ...MEMBERS.map((member) => member.email)];
}

/** Fills an empty database with the demo workspace and signs Maya in. Returns her session token. */
export async function seedDemoWorkspace(prisma: PrismaClient, timeZone: string) {
  const taskIds = TASKS.map((_, index) => `demo-task-${String(index + 1).padStart(2, "0")}`);
  const session = newSessionToken();

  await prisma.user.createMany({
    data: Object.values(DEMO_PEOPLE).map((person, index) => ({
      ...person,
      // The demo accounts have no password: the screenshots sign in with a session made here.
      emailVerifiedAt: at(-30 + index, "09:00"),
      createdAt: at(-30 + index, "09:00"),
      updatedAt: at(-30 + index, "09:00"),
      lastActiveAt: today,
      aiNoticeAcceptedAt: at(-30 + index, "09:05"),
      timeZone,
    })),
  });
  await prisma.session.create({ data: { token: session.stored, userId: maya.id, expiresAt: at(30, "09:00"), createdAt: today } });

  await prisma.project.createMany({
    data: Object.values(DEMO_PROJECTS).map((project, index) => ({ ...project, userId: maya.id, createdAt: at(-21 + index * 4, "09:00") })),
  });
  await prisma.projectMember.createMany({ data: MEMBERS.map((member) => ({ ...member, updatedAt: member.createdAt })) });

  await prisma.note.createMany({
    data: NOTES.map(({ project, ...note }) => ({ ...note, projectId: project?.id, userId: maya.id })),
  });

  await prisma.task.createMany({
    data: TASKS.map((task, index) => ({
      id: taskIds[index],
      number: FIRST_TASK_NUMBER + index,
      title: task.title,
      status: task.status ?? "TODO",
      priority: task.priority ?? "NONE",
      dueDate: task.due === undefined ? undefined : day(task.due),
      completedAt: task.done,
      projectId: task.project?.id,
      assigneeId: task.assignee,
      userId: maya.id,
      createdAt: task.createdAt,
      updatedAt: task.done ?? task.createdAt,
    })),
  });
  // Tasks made in the app later carry on from the demo's numbers.
  await prisma.$executeRawUnsafe(`SELECT setval('"Task_number_seq"', ${FIRST_TASK_NUMBER + TASKS.length - 1})`);

  await prisma.event.createMany({
    data: EVENTS.map(({ project, start, end, allDay, ...event }) => ({
      ...event,
      startTime: start,
      endTime: end,
      hasStartTime: !allDay,
      hasEndTime: Boolean(end),
      projectId: project?.id,
      userId: maya.id,
      updatedAt: event.createdAt,
    })),
  });

  await prisma.projectComment.createMany({
    data: MESSAGES.map((message, index) => ({
      id: `demo-message-${String(index + 1).padStart(2, "0")}`,
      projectId: message.project.id,
      userId: message.from.id,
      message: message.message,
      createdAt: message.at,
      updatedAt: message.at,
    })),
  });

  await prisma.activity.createMany({
    data: ACTIVITY.map((activity, index) => ({ ...activity, id: `demo-activity-${String(index + 1).padStart(2, "0")}` })),
  });

  await resetVisitState(prisma);
  return session.token;
}

/**
 * Puts back what opening a page changes, so every picture starts from the same workspace: a chat
 * marks its messages read, and a project or note becomes Home's shortcut.
 */
export async function resetVisitState(prisma: PrismaClient) {
  await prisma.projectChatRead.deleteMany({ where: { userId: maya.id } });
  await prisma.projectChatRead.createMany({ data: CHAT_READS.map((read) => ({ ...read, userId: maya.id })) });
  await prisma.recentShortcut.deleteMany({ where: { userId: maya.id } });
  await prisma.recentShortcut.create({
    data: {
      userId: maya.id,
      projectId: website.id,
      projectOpenedAt: at(0, "09:15"),
      noteId: "demo-note-checklist",
      noteOpenedAt: at(0, "08:40"),
      createdAt: at(0, "08:40"),
      updatedAt: at(0, "09:15"),
    },
  });
}
