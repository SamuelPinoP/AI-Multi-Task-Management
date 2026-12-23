// Whether a page someone comes back to needs refreshing (#685). Kept free of server imports: the app
// shell reads the header's name, and a unit test checks the tables below against the schema.

/** Carries the workspace stamp a page last saw to `/api/workspace-nav`, which then answers with the counts only when it changed. */
export const WORKSPACE_STAMP_HEADER = "x-workspace-stamp";

/**
 * Carries the address of the page someone came back to, with that same question: when it shows tasks of a project
 * connected to GitHub, what their pull requests did meanwhile is asked for first (#283).
 */
export const WORKSPACE_RETURN_HEADER = "x-workspace-return";

/**
 * The tables whose rows workspace pages show. The stamp (`getWorkspaceStamp()`) counts the reader's rows in each,
 * and their projects', and takes the latest time any of them changed, so a row added, edited or removed changes it.
 */
export const STAMP_TABLES = [
  "Task",
  "TaskLabel",
  "TaskComment",
  "TaskLink",
  "TaskDependency",
  "Note",
  "Attachment",
  "Event",
  "Project",
  "ProjectMember",
  "ProjectSection",
  "ProjectPhoto",
  "ProjectComment",
  "ProjectInvitation",
  "FailingCheck",
  "ProjectChatRead",
  "DirectChat",
  "DirectMessage",
  "DirectChatRead",
  "Label",
  "WeeklyGoal",
  "TreePage",
  "TreeNode",
  "Notification",
  "AgentChat",
  "AgentProposal",
  "McpGrant",
  "OAuthAccount",
  "User",
] as const;

/** Every other table, and why a change to it needn't refresh a page someone comes back to. */
export const STAMP_SKIPPED: Record<string, string> = {
  AgentRun: "Usage accounting for the AI's allowance; every run also adds a message, which moves its chat.",
  AgentChatMessage: "Its chat's updatedAt moves with every message.",
  McpClient: "An app's registration, shown only through a grant.",
  McpAuthorizationCode: "Short-lived sign-in codes for apps.",
  McpRefreshToken: "Apps' tokens, never shown.",
  McpToolCall: "A log for the owner's usage page, which always refreshes.",
  Session: "Sign-in sessions, never listed.",
  SignInEvent: "A log for the owner's users page, which always refreshes.",
  PasswordResetToken: "Never shown.",
  EmailVerificationToken: "Never shown.",
  PushSubscription: "Belongs to one device, which changes it itself.",
  TaskEvent: "A task's history: each entry comes with a change to the task, which moves its updatedAt.",
  Activity:
    "A log written with each change it records, to a task, note, event, project or message, which moves the stamp itself. It only grows and has no index for a reader, so reading it would mean reading all of it.",
  ProjectCommentAttachment: "Added with its message, which counts.",
  ProjectChatAttachmentUpload: "Uploads still in progress.",
  Device: "A sign-in that keeps attached files (#743), never listed.",
  AttachmentCopy: "Which devices have an attached file (#743): each knows its own, and what the others have to do moves the attachment's changedAt.",
  WaitingFile: "An attached file on its way to other devices (#743): once it's there for them, the attachment's changedAt moves.",
  RateLimit: "Never shown.",
  EmailHourlyCount: "Never shown.",
  SignupSummary: "Which weeks' sign-up summaries were emailed to the admins (#699), never shown.",
  RecentShortcut: "Fetched each time the search opens.",
  SyncRecord: "Read only by the Android app's sync (#688), never by a page.",
  ProjectChatChange: "Read only by the Android app's chats (#746), never by a page: each row comes with a change to a message, which counts.",
  PhonePush: "Where the Android app's push messages go (#689), read only to send them; no page shows it.",
  GithubRepositoryList: "What the GitHub picker offers (#487): read once, by the page that opens it right after it's written.",
  SyncedIssue: "Which GitHub issues became tasks (#488) or were made from one (#490), read only by the sync; each comes with its task, or the task's link.",
  ProjectImport: "How far an import got (#489): the tasks it makes count.",
  GoogleSignInNonce: "One-time values for the Android app's Google sign-in (#725), never shown.",
};

/** Pages that show every account's data, which the reader's own stamp can't tell about: they refresh each time someone comes back. */
export function refreshesOnEveryReturn(pathname: string) {
  return pathname === "/usage" || pathname === "/users" || pathname.startsWith("/users/");
}
